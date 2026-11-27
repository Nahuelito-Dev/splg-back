import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Repository } from 'typeorm';
import { conCodigo, CODIGOS_DE_ERROR } from '../../common/errors/con-codigo';
import { traducirErrorDeBase } from '../../common/errors/db-exceptions';
import { CustomerVeto } from '../entities/customer-veto.entity';
import { CustomersService } from '../customer.service';
import { clienteVetado } from './cliente-vetado.error';
import { VetoDeClienteDto } from './veto.dto';

/**
 * El veto de una distribuidora a uno de sus clientes. Vetado, el cliente no
 * puede operar con esa empresa (`AuthGuard` responde 403
 * `CUSTOMER_VETOED_IN_DISTRIBUTOR` en cada ruta con su `X-Distributor`); con
 * las demás empresas y con el catálogo público opera igual. Levantarlo es
 * borrado lógico: la fila queda con quién, cuándo y por qué.
 */
@Injectable()
export class VetoDeClientesService {
  private readonly logger = new Logger(VetoDeClientesService.name);

  constructor(
    @InjectRepository(CustomerVeto)
    private readonly vetos: Repository<CustomerVeto>,
    private readonly customers: CustomersService,
  ) {}

  /** Si la cuenta tiene un veto vigente de esa distribuidora. Lo consulta el guard en cada request del cliente. */
  estaVetado(userId: string, distributorId: string): Promise<boolean> {
    return this.vetos.exists({
      where: { userId, distributorId, liftedAt: IsNull() },
    });
  }

  /**
   * 403 `CUSTOMER_VETOED_IN_DISTRIBUTOR` si la empresa vetó a esa cuenta. Lo
   * llaman los casos de uso que deciden la empresa de un pedido (el guard sólo
   * ve el `X-Distributor`, y un pedido sin header cae a la empresa por defecto).
   */
  async assertNoVetado(userId: string, distributorId: string): Promise<void> {
    if (await this.estaVetado(userId, distributorId)) throw clienteVetado();
  }

  /** Los vetos vigentes de esas cuentas con la distribuidora, por `userId`. */
  async vigentesDe(
    userIds: string[],
    distributorId: string,
  ): Promise<Map<string, CustomerVeto>> {
    if (userIds.length === 0) return new Map();
    const filas = await this.vetos.find({
      where: { userId: In(userIds), distributorId, liftedAt: IsNull() },
    });
    return new Map(filas.map((v) => [v.userId, v]));
  }

  /** 404 si el cliente no es de la distribuidora; 409 si ya está vetado. */
  async vetar(
    customerId: string,
    distributorId: string,
    actorUserId: string,
    reason: string,
  ): Promise<VetoDeClienteDto> {
    const customer = await this.customers.findOne(customerId);
    await this.customers.assertDeLaDistribuidora(
      { customer_id: customerId },
      distributorId,
    );
    try {
      return await this.vetos.manager.transaction(async (manager) => {
        const repo = manager.getRepository(CustomerVeto);
        if (await this.vigenteEn(repo, customer.userId, distributorId)) {
          throw this.yaVetado();
        }
        return vetoADto(
          await repo.save(
            repo.create({
              userId: customer.userId,
              distributorId,
              reason,
              vetoedByUserId: actorUserId,
              liftedAt: null,
              liftedByUserId: null,
            }),
          ),
        );
      });
    } catch (error) {
      // La carrera que gana la restricción única: mismo 409 con su código.
      if (esVetoVigenteDuplicado(error)) throw this.yaVetado();
      traducirErrorDeBase(error, this.logger, 'veto de clientes');
    }
  }

  /** 404 si el cliente no es de la distribuidora; 409 si no está vetado. */
  async levantar(
    customerId: string,
    distributorId: string,
    actorUserId: string,
  ): Promise<VetoDeClienteDto> {
    const customer = await this.customers.findOne(customerId);
    await this.exigirRelacion(customerId, customer.userId, distributorId);
    return this.vetos.manager.transaction(async (manager) => {
      const repo = manager.getRepository(CustomerVeto);
      const veto = await repo.findOne({
        where: {
          userId: customer.userId,
          distributorId,
          liftedAt: IsNull(),
        },
        lock: { mode: 'pessimistic_write' },
      });
      if (!veto) {
        throw conCodigo(
          ConflictException,
          409,
          'El cliente no está vetado por esta distribuidora',
          CODIGOS_DE_ERROR.CUSTOMER_NOT_VETOED,
        );
      }
      veto.liftedAt = new Date();
      veto.liftedByUserId = actorUserId;
      return vetoADto(await repo.save(veto));
    });
  }

  /** La historia de vetos del cliente con la distribuidora, del más nuevo al más viejo. */
  async historial(
    customerId: string,
    distributorId: string,
  ): Promise<VetoDeClienteDto[]> {
    const customer = await this.customers.findOne(customerId);
    await this.exigirRelacion(customerId, customer.userId, distributorId);
    const filas = await this.vetos.find({
      where: { userId: customer.userId, distributorId },
      order: { vetoedAt: 'DESC', vetoId: 'ASC' },
    });
    return filas.map(vetoADto);
  }

  /**
   * Para levantar o leer la historia alcanza con que la empresa tenga vetos de
   * esa cuenta: un cliente vetado y después dado de baja de la cartera tiene
   * que poder levantarse. Sin vetos previos hay que ser su cliente (404).
   */
  private async exigirRelacion(
    customerId: string,
    userId: string,
    distributorId: string,
  ): Promise<void> {
    if (await this.vetos.exists({ where: { userId, distributorId } })) return;
    await this.customers.assertDeLaDistribuidora(
      { customer_id: customerId },
      distributorId,
    );
  }

  private yaVetado(): ConflictException {
    return conCodigo(
      ConflictException,
      409,
      'El cliente ya está vetado por esta distribuidora',
      CODIGOS_DE_ERROR.CUSTOMER_ALREADY_VETOED,
    );
  }

  private vigenteEn(
    repo: Repository<CustomerVeto>,
    userId: string,
    distributorId: string,
  ): Promise<boolean> {
    return repo.exists({
      where: { userId, distributorId, liftedAt: IsNull() },
    });
  }
}

function esVetoVigenteDuplicado(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const e = error as {
    code?: unknown;
    constraint?: unknown;
    driverError?: unknown;
  };
  const base = (e.driverError ?? e) as { code?: unknown; constraint?: unknown };
  return (
    base.code === '23505' && base.constraint === 'UQ_customer_veto_vigente'
  );
}

export function vetoADto(veto: CustomerVeto): VetoDeClienteDto {
  const dto = new VetoDeClienteDto();
  dto.vetoId = veto.vetoId;
  dto.userId = veto.userId;
  dto.distributorId = veto.distributorId;
  dto.reason = veto.reason;
  dto.vetoedByUserId = veto.vetoedByUserId;
  dto.vetoedAt = veto.vetoedAt;
  dto.liftedAt = veto.liftedAt;
  dto.liftedByUserId = veto.liftedByUserId;
  return dto;
}
