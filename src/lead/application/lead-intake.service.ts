import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { Brackets, DataSource, EntityManager } from 'typeorm';
import type { ConfiguracionDeLeads } from '../../common/config/leads.config';
import { CODIGOS_DE_ERROR, conCodigo } from '../../common/errors/con-codigo';
import { codigoSqlDelError } from '../../common/errors/db-exceptions';
import { crearValidationPipe } from '../../common/validation/validation-pipe';
import { claveDeRepetidos, normalizarCorreo } from '../domain/lead-contacto';
import {
  ResultadoDeFirma,
  verificarFirmaDeIngesta,
} from '../domain/firma-de-ingesta';
import {
  ESTADOS_ABIERTOS,
  LeadEventType,
  LeadIngestOutcome,
  LeadSource,
  LeadStatus,
} from '../domain/lead.enums';
import { LeadEvent } from '../entities/lead-event.entity';
import { LeadIngest } from '../entities/lead-ingest.entity';
import { Lead } from '../entities/lead.entity';
import { LeadIngestDto } from '../presentation/dto/lead-input.dto';
import { TOPE_DEL_CUERPO_BYTES } from '../presentation/limite-del-cuerpo';
import { CODIGOS_DE_LEAD, faltaElContacto } from './lead-errors';
import { LeadNoticesService } from './lead-notices.service';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const UNICO_VIOLADO = '23505';

/** El validador de la API, sin descartar los campos de más: el cuerpo completo se guarda tal cual. */
const validador = crearValidationPipe({
  whitelist: false,
  forbidNonWhitelisted: false,
});

export interface PedidoDeIngesta {
  /** El cuerpo tal como llegó (lo que se firmó). */
  cuerpoCrudo: Buffer | undefined;
  /** El cuerpo ya interpretado. */
  cuerpo: unknown;
  firma: string | undefined;
  marcaDeTiempo: string | undefined;
  /** `X-Lead-Client-Ip` tal como llegó (va firmada). */
  ipDelVisitante?: string;
  idempotencyKey: string | undefined;
}

export interface ResultadoDeIngesta {
  leadId: string;
  /** `true`: lead nuevo (201); `false`: se sumó a uno abierto (200). */
  created: boolean;
}

function esObjeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor);
}

/** Una identidad por cada medio de contacto presente, ordenadas. */
export function identidadesDeContacto(
  email: string | null,
  phone: string | null,
): string[] {
  const identidades: string[] = [];
  if (email) identidades.push(`email:${email}`);
  if (phone) identidades.push(`phone:${phone}`);
  return identidades.sort();
}

function huella(cuerpo: Buffer): string {
  return createHash('sha256').update(cuerpo).digest('hex');
}

/**
 * El alta pública de leads desde la landing (LEADS.md §3). Firmada con HMAC,
 * idempotente por `Idempotency-Key` y sin duplicar: un formulario repetido del
 * mismo correo o teléfono con un lead abierto suma un evento al que ya existe.
 */
@Injectable()
export class LeadIntakeService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly config: ConfigService,
    private readonly avisos: LeadNoticesService,
  ) {}

  async ingestar(pedido: PedidoDeIngesta): Promise<ResultadoDeIngesta> {
    const secreto =
      this.config.get<ConfiguracionDeLeads>('leads')?.ingestSecret;
    if (!secreto) {
      throw conCodigo(
        ServiceUnavailableException,
        503,
        'La recepción de leads no está configurada en este entorno',
        CODIGOS_DE_LEAD.INGEST_NOT_CONFIGURED,
      );
    }
    const crudo = pedido.cuerpoCrudo ?? Buffer.alloc(0);
    if (crudo.length > TOPE_DEL_CUERPO_BYTES) {
      throw conCodigo(
        PayloadTooLargeException,
        413,
        'El pedido es demasiado grande',
        CODIGOS_DE_LEAD.PAYLOAD_TOO_LARGE,
      );
    }
    this.exigirFirma(secreto, crudo, pedido);

    const clave = pedido.idempotencyKey?.trim();
    if (!clave || !UUID.test(clave)) {
      throw conCodigo(
        BadRequestException,
        400,
        'Falta la clave de idempotencia (cabecera Idempotency-Key) o no es un UUID',
        CODIGOS_DE_ERROR.IDEMPOTENCY_KEY_INVALID,
      );
    }
    if (!esObjeto(pedido.cuerpo)) {
      throw conCodigo(
        BadRequestException,
        400,
        'El cuerpo del pedido tiene que ser un objeto JSON',
        CODIGOS_DE_LEAD.BODY_INVALID,
      );
    }
    const cuerpo = pedido.cuerpo;
    const dto = await this.validar(cuerpo);
    const hash = huella(crudo);
    const claveEnMinusculas = clave.toLowerCase();

    try {
      const { resultado, despues } = await this.dataSource.transaction(
        (manager) =>
          this.guardar(manager, claveEnMinusculas, hash, dto, cuerpo),
      );
      despues?.();
      return resultado;
    } catch (error) {
      // Otro pedido con la misma clave terminó primero: se responde lo que respondió él.
      if (codigoSqlDelError(error) === UNICO_VIOLADO) {
        const previo = await this.previo(
          this.dataSource.manager,
          claveEnMinusculas,
          hash,
        );
        if (previo) return previo;
      }
      throw error;
    }
  }

  private exigirFirma(
    secreto: string,
    cuerpo: Buffer,
    pedido: PedidoDeIngesta,
  ): void {
    const resultado = verificarFirmaDeIngesta({
      secreto,
      cuerpo,
      firma: pedido.firma,
      marcaDeTiempo: pedido.marcaDeTiempo,
      ipDelVisitante: pedido.ipDelVisitante ?? '',
      ahora: new Date(),
    });
    if (resultado === ResultadoDeFirma.VALIDA) return;
    if (resultado === ResultadoDeFirma.FUERA_DE_VENTANA) {
      throw conCodigo(
        UnauthorizedException,
        401,
        'El pedido venció: la hora de la firma está fuera de los 5 minutos permitidos',
        CODIGOS_DE_LEAD.SIGNATURE_EXPIRED,
      );
    }
    throw conCodigo(
      UnauthorizedException,
      401,
      'La firma del pedido no es válida',
      CODIGOS_DE_LEAD.SIGNATURE_INVALID,
    );
  }

  private async validar(
    cuerpo: Record<string, unknown>,
  ): Promise<LeadIngestDto> {
    const validado: unknown = await validador.transform(cuerpo, {
      type: 'body',
      metatype: LeadIngestDto,
    });
    if (!(validado instanceof LeadIngestDto)) {
      throw new TypeError('El cuerpo no se convirtió a LeadIngestDto');
    }
    return validado;
  }

  /** Lo que ya se respondió con esa clave: lo mismo si el cuerpo es el mismo, 409 si cambió. */
  private async previo(
    manager: EntityManager,
    clave: string,
    hash: string,
  ): Promise<ResultadoDeIngesta | null> {
    const registro = await manager
      .getRepository(LeadIngest)
      .findOneBy({ idempotencyKey: clave });
    if (!registro) return null;
    if (registro.bodyHash !== hash) {
      throw conCodigo(
        ConflictException,
        409,
        'Esa clave de idempotencia ya se usó con otro contenido',
        CODIGOS_DE_ERROR.IDEMPOTENCY_KEY_REUSED,
      );
    }
    return {
      leadId: registro.leadId,
      created: registro.outcome === LeadIngestOutcome.CREATED,
    };
  }

  private async guardar(
    manager: EntityManager,
    clave: string,
    hash: string,
    dto: LeadIngestDto,
    cuerpo: Record<string, unknown>,
  ): Promise<{ resultado: ResultadoDeIngesta; despues?: () => void }> {
    const repetida = await this.previo(manager, clave, hash);
    if (repetida) return { resultado: repetida };

    const email = normalizarCorreo(dto.email);
    const phone = dto.phone ?? null;
    if (!email && !phone) throw faltaElContacto();
    const dedupeKey = claveDeRepetidos(email, phone);
    // Una sola alta a la vez por cada medio de contacto: la búsqueda del lead abierto mira el
    // correo O el teléfono, así que dos formularios que comparten uno solo también se serializan.
    // Las identidades se toman en orden estable para que dos pedidos cruzados no se traben.
    for (const identidad of identidadesDeContacto(email, phone)) {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `lead:${identidad}`,
      ]);
    }

    const abierto = await this.buscarAbierto(manager, email, phone);
    const ahora = new Date();
    const destinatarios = await this.avisos.destinatarios();
    let lead: Lead;
    let evento: LeadEvent;
    let outcome: LeadIngestOutcome;
    if (abierto) {
      outcome = LeadIngestOutcome.RESUBMITTED;
      abierto.lastActivityAt = ahora;
      lead = await manager.getRepository(Lead).save(abierto);
      evento = await manager.getRepository(LeadEvent).save(
        manager.getRepository(LeadEvent).create({
          leadId: lead.leadId,
          type: LeadEventType.FORM_RESUBMITTED,
          note: dto.message ?? null,
          payload: { form: cuerpo },
          actorUserId: null,
        }),
      );
    } else {
      outcome = LeadIngestOutcome.CREATED;
      lead = await manager.getRepository(Lead).save(
        manager.getRepository(Lead).create({
          source: LeadSource.LANDING_FORM,
          status: LeadStatus.NEW,
          contactName: dto.contactName,
          companyName: dto.companyName ?? null,
          city: dto.city ?? null,
          driversCount: dto.driversCount ?? null,
          ordersPerDay: dto.ordersPerDay ?? null,
          email,
          phone,
          message: dto.message ?? null,
          formPayload: cuerpo,
          utm: this.utmDe(dto),
          dedupeKey,
          lastActivityAt: ahora,
        }),
      );
      evento = await manager.getRepository(LeadEvent).save(
        manager.getRepository(LeadEvent).create({
          leadId: lead.leadId,
          type: LeadEventType.CREATED,
          toStatus: LeadStatus.NEW,
          payload: { source: LeadSource.LANDING_FORM },
          actorUserId: null,
        }),
      );
    }
    await manager.getRepository(LeadIngest).insert({
      idempotencyKey: clave,
      bodyHash: hash,
      outcome,
      leadId: lead.leadId,
    });

    const repetido = outcome === LeadIngestOutcome.RESUBMITTED;
    const claveDelAviso = repetido
      ? `${lead.leadId}:resubmitted:${evento.eventId}`
      : `${lead.leadId}:created`;
    await this.avisos.encolarCorreo(
      manager,
      lead,
      claveDelAviso,
      repetido,
      destinatarios,
    );
    // El aviso de la bandeja queda guardado en la misma transacción que el lead (no se pierde si
    // el proceso cae); sólo el empujón por el socket sale después del commit.
    const aviso = await this.avisos.guardarEnLaBandeja(
      manager,
      lead,
      claveDelAviso,
      repetido,
    );
    return {
      resultado: { leadId: lead.leadId, created: !repetido },
      despues: () => this.avisos.empujarAlPanel(aviso),
    };
  }

  private utmDe(dto: LeadIngestDto): Record<string, string> | null {
    if (!dto.utm) return null;
    const limpio = Object.fromEntries(
      Object.entries(dto.utm).filter(
        (par): par is [string, string] =>
          typeof par[1] === 'string' && par[1].trim() !== '',
      ),
    );
    return Object.keys(limpio).length > 0 ? limpio : null;
  }

  private buscarAbierto(
    manager: EntityManager,
    email: string | null,
    phone: string | null,
  ): Promise<Lead | null> {
    return manager
      .getRepository(Lead)
      .createQueryBuilder('l')
      .where('l.status IN (:...abiertos)', { abiertos: ESTADOS_ABIERTOS })
      .andWhere(
        new Brackets((qb) => {
          if (email) qb.orWhere('l.email = :email', { email });
          if (phone) qb.orWhere('l.phone = :phone', { phone });
        }),
      )
      .orderBy('l.createdAt', 'DESC')
      .getOne();
  }
}
