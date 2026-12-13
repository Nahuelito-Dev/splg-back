import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { STATUS_CODES } from 'http';
import { DataSource, EntityManager } from 'typeorm';
import { AdminService } from '../../admin/admin.service';
import { AuditoriaDeDatos } from '../../audit/data/auditoria-de-datos';
import { AuditActionTypeId } from '../../audit/entities/audit-action-type.entity';
import { RoleType } from '../../common/constants/role-type.enum';
import {
  leerConfiguracionDePlataforma,
  type ConfiguracionDePlataforma,
} from '../../common/config/plataforma.config';
import { CODIGOS_DE_ERROR, conCodigo } from '../../common/errors/con-codigo';
import { errorCode, errorMessage } from '../../common/errors/error-message';
import { pedirAvisoAlAdmin } from '../../common/events/aviso-al-admin';
import {
  EmailService,
  TIPO_DE_CORREO_DE_ACCESO,
} from '../../email/email.service';
import { EmployeeService } from '../../employee/employee.service';
import { FirebaseAuthPort } from '../../firebase/ports/firebase-auth.port';
import { RoleService } from '../../role/role.service';
import { UsersService } from '../../users/users.service';
import { TopesDelPlanService } from '../access/topes-del-plan.service';
import type {
  CompanyAdminAccessLinkDto,
  CompanyAdminBlockDto,
  CompanyAdminCreatedDto,
  CreateCompanyAdminDto,
} from '../dto/company-admins.dto';

/** Cada cuánto se puede pedir otro correo de acceso para la misma cuenta. */
export const ESPERA_ENTRE_ACCESOS_SEGUNDOS = 5 * 60;

export const TIPO_DE_AVISO_DE_ADMINISTRADOR = 'platform_admin_change';

/** Lo que hizo la plataforma sobre un administrador: va a la auditoría y al aviso a la empresa. */
export type CambioDeAdministrador =
  | 'created'
  | 'access_link'
  | 'blocked'
  | 'unblocked';

const ACCION_EN_LA_AUDITORIA: Record<CambioDeAdministrador, string> = {
  created: 'alta de administrador',
  access_link: 'nuevo enlace de acceso',
  blocked: 'bloqueo de administrador',
  unblocked: 'desbloqueo de administrador',
};

/** El título del aviso a la empresa: lo hizo la plataforma, con su nombre de la configuración. */
export function tituloDelAviso(
  plataforma: string,
  cambio: CambioDeAdministrador,
): string {
  switch (cambio) {
    case 'created':
      return `${plataforma} dio de alta a un administrador`;
    case 'access_link':
      return `${plataforma} volvió a enviar el acceso a un administrador`;
    case 'blocked':
      return `${plataforma} bloqueó a un administrador`;
    case 'unblocked':
      return `${plataforma} desbloqueó a un administrador`;
  }
}

export function cuerpoDelAviso(nombre: string, motivo: string): string {
  return `Administrador: ${nombre}. Motivo: ${motivo}`;
}

interface FilaDeEmpresa {
  name: string;
  slug: string;
}

interface FilaDeAdministrador {
  user_id: string;
  full_name: string | null;
  email: string | null;
  blocked: boolean;
}

function empresaInexistente(): NotFoundException {
  return conCodigo(
    NotFoundException,
    404,
    'La empresa no existe o está dada de baja',
    CODIGOS_DE_ERROR.COMPANY_NOT_FOUND,
  );
}

function administradorInexistente(): NotFoundException {
  return conCodigo(
    NotFoundException,
    404,
    'Esa cuenta no es un administrador de la empresa',
    CODIGOS_DE_ERROR.COMPANY_ADMIN_NOT_FOUND,
  );
}

function correoTomado(): ConflictException {
  return conCodigo(
    ConflictException,
    409,
    'Ese correo ya tiene una cuenta: el administrador nuevo necesita un correo sin cuenta',
    CODIGOS_DE_ERROR.EMAIL_ALREADY_REGISTERED,
  );
}

function telefonoTomado(): ConflictException {
  return conCodigo(
    ConflictException,
    409,
    'Ese teléfono ya tiene una cuenta',
    CODIGOS_DE_ERROR.PHONE_ALREADY_REGISTERED,
  );
}

function firebaseNoDisponible(): ServiceUnavailableException {
  return conCodigo(
    ServiceUnavailableException,
    503,
    'No se pudo crear la cuenta: el servicio de cuentas no respondió. No se creó nada; reintentá en unos minutos',
    CODIGOS_DE_ERROR.FIREBASE_UNAVAILABLE,
  );
}

function cuentaBloqueada(): ConflictException {
  return conCodigo(
    ConflictException,
    409,
    'La cuenta está bloqueada: desbloqueala antes de enviarle el acceso',
    CODIGOS_DE_ERROR.COMPANY_ADMIN_BLOCKED,
  );
}

/** El 429 de un enlace pedido hace poco: lleva cuántos segundos faltan para el siguiente. */
export class AccesoPedidoHacePoco extends HttpException {
  constructor(readonly retryAfterSeconds: number) {
    super(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        message:
          'Ya se envió un acceso a esta cuenta hace poco: esperá unos minutos para pedir otro',
        error: STATUS_CODES[HttpStatus.TOO_MANY_REQUESTS],
        code: CODIGOS_DE_ERROR.COMPANY_ADMIN_ACCESS_LINK_COOLDOWN,
        retryAfterSeconds,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

function unicaDeUsuarioViolada(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, table } = error as Record<string, unknown>;
  return code === '23505' && table === 'user';
}

/**
 * Los administradores de una empresa, manejados por la plataforma: alta (sin
 * contraseña, con un correo con el enlace para crearla), reenvío del acceso y
 * bloqueo o desbloqueo. Cada cambio queda en la auditoría de datos con el
 * motivo y quién lo hizo, y la empresa lo ve en su bandeja.
 *
 * La cuenta de acceso (Firebase) es externa: se crea antes de la transacción y
 * si la base falla se borra por el uid que creó esta llamada, nunca por correo.
 */
@Injectable()
export class CompanyAdminsService {
  private readonly logger = new Logger(CompanyAdminsService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly firebaseAuth: FirebaseAuthPort,
    private readonly users: UsersService,
    private readonly admins: AdminService,
    private readonly employees: EmployeeService,
    private readonly roles: RoleService,
    private readonly topes: TopesDelPlanService,
    private readonly correos: EmailService,
    private readonly eventos: EventEmitter2,
    private readonly config: ConfigService,
  ) {}

  async crear(
    distributorId: string,
    dto: CreateCompanyAdminDto,
  ): Promise<CompanyAdminCreatedDto> {
    await this.empresaVigente(this.dataSource.manager, distributorId, false);
    const rol = await this.roles.findByType(RoleType.ADMIN);
    if (!rol) {
      throw new InternalServerErrorException(
        'No se pudo preparar el alta: falta el rol de administrador',
      );
    }
    await this.asegurarCuentaNueva(dto.email, dto.phoneNumber);

    const uid = await this.crearCuentaDeAcceso(dto);
    let creado: { userId: string; empresa: FilaDeEmpresa };
    try {
      creado = await this.dataSource.transaction(async (manager) => {
        const empresa = await this.empresaVigente(manager, distributorId, true);
        await this.topes.asegurarLugar(manager, distributorId, RoleType.ADMIN);
        const usuario = await this.users.crearEnTransaccion(manager, {
          email: dto.email,
          fullName: dto.fullName,
          ...(dto.phoneNumber ? { phoneNumber: dto.phoneNumber } : {}),
          firebaseUid: uid,
          roleId: rol.roleId,
        });
        await this.admins.crearPerfil(manager, usuario.userId, distributorId);
        await this.employees.crearParaUsuario(manager, {
          rol: RoleType.ADMIN,
          distributorId,
          userId: usuario.userId,
          fullName: dto.fullName,
        });
        await this.correos.encolarAccesoDeAdministrador(manager, {
          to: dto.email,
          displayName: dto.fullName,
          companyName: empresa.name,
          slug: empresa.slug,
          distributorId,
          recipientUserId: usuario.userId,
          pedidoId: randomUUID(),
        });
        await this.auditar(
          manager,
          distributorId,
          usuario.userId,
          'created',
          dto.reason,
        );
        return { userId: usuario.userId, empresa };
      });
    } catch (error) {
      await this.firebaseAuth.deleteUserSafe(uid, this.logger);
      throw await this.traducirFalla(error, dto);
    }

    this.avisarALaEmpresa(
      distributorId,
      creado.userId,
      'created',
      dto.fullName,
      dto.reason,
    );
    return {
      userId: creado.userId,
      name: dto.fullName,
      email: dto.email,
      pendingAccess: true,
    };
  }

  async reenviarAcceso(
    distributorId: string,
    userId: string,
    reason: string,
  ): Promise<CompanyAdminAccessLinkDto> {
    const nombre = await this.dataSource.transaction(async (manager) => {
      const empresa = await this.empresaVigente(manager, distributorId, false);
      const admin = await this.administradorDe(manager, distributorId, userId);
      if (admin.blocked) throw cuentaBloqueada();
      if (!admin.email) throw administradorInexistente();
      // Un lock por cuenta: dos pedidos a la vez se ordenan y el segundo ve el correo del primero.
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `acceso-de-administrador:${userId}`,
      ]);
      const falta = await this.segundosParaOtroAcceso(manager, userId);
      if (falta > 0) throw new AccesoPedidoHacePoco(falta);
      const nombreCompleto = admin.full_name?.trim() || admin.email;
      await this.correos.encolarAccesoDeAdministrador(manager, {
        to: admin.email,
        displayName: nombreCompleto,
        companyName: empresa.name,
        slug: empresa.slug,
        distributorId,
        recipientUserId: userId,
        pedidoId: randomUUID(),
      });
      await this.auditar(manager, distributorId, userId, 'access_link', reason);
      return nombreCompleto;
    });
    this.avisarALaEmpresa(distributorId, userId, 'access_link', nombre, reason);
    return { userId, queued: true };
  }

  async bloquear(
    distributorId: string,
    userId: string,
    blocked: boolean,
    reason: string,
  ): Promise<CompanyAdminBlockDto> {
    const admin = await this.dataSource.transaction(async (manager) => {
      await this.empresaVigente(manager, distributorId, false);
      return this.administradorDe(manager, distributorId, userId);
    });
    if (admin.blocked === blocked) return { userId, blocked, changed: false };

    const cambio: CambioDeAdministrador = blocked ? 'blocked' : 'unblocked';
    // Mismo camino y mismas reglas que el bloqueo desde la empresa: cierra las
    // sesiones, revoca los tokens, corta las conexiones y no deja a la empresa
    // sin administrador activo (409). La auditoría va en su transacción.
    await this.users.toggleBlockUser(userId, blocked, (manager) =>
      this.auditar(manager, distributorId, userId, cambio, reason),
    );
    this.avisarALaEmpresa(
      distributorId,
      userId,
      cambio,
      admin.full_name?.trim() || admin.email || 'sin nombre',
      reason,
    );
    return { userId, blocked, changed: true };
  }

  /** La empresa vigente (no dada de baja; suspendida sí). Con `bloquear`, no se la da de baja mientras dura la transacción. */
  private async empresaVigente(
    manager: EntityManager,
    distributorId: string,
    bloquear: boolean,
  ): Promise<FilaDeEmpresa> {
    const filas = await manager.query<FilaDeEmpresa[]>(
      `SELECT "name", "slug" FROM "distributor"
        WHERE "distributor_id" = $1 AND "deletedAt" IS NULL${bloquear ? ' FOR SHARE' : ''}`,
      [distributorId],
    );
    if (!filas[0]) throw empresaInexistente();
    return filas[0];
  }

  /** El administrador de ESA empresa: un super administrador, un cliente, un chofer o el de otra empresa son 404. */
  private async administradorDe(
    manager: EntityManager,
    distributorId: string,
    userId: string,
  ): Promise<FilaDeAdministrador> {
    const filas = await manager.query<FilaDeAdministrador[]>(
      `SELECT u."user_id", u."full_name", u."email", u."blocked"
         FROM "admin" a
         JOIN "user" u ON u."user_id" = a."user_id" AND u."deletedAt" IS NULL
         JOIN "role" r ON r."role_id" = u."role_id" AND r."type" = $3
        WHERE a."distributor_id" = $1 AND a."user_id" = $2`,
      [distributorId, userId, RoleType.ADMIN],
    );
    if (!filas[0]) throw administradorInexistente();
    return filas[0];
  }

  private async segundosParaOtroAcceso(
    manager: EntityManager,
    userId: string,
  ): Promise<number> {
    const filas = await manager.query<Array<{ falta: string | number | null }>>(
      `SELECT CEIL(EXTRACT(EPOCH FROM (MAX("created_at") + make_interval(secs => $2) - now()))) AS falta
         FROM "email_outbox"
        WHERE "recipient_user_id" = $1 AND "type" = $3`,
      [userId, ESPERA_ENTRE_ACCESOS_SEGUNDOS, TIPO_DE_CORREO_DE_ACCESO],
    );
    return Math.max(0, Number(filas[0]?.falta ?? 0));
  }

  private async asegurarCuentaNueva(
    email: string,
    phoneNumber: string | undefined,
  ): Promise<void> {
    const existe = await this.users.checkUserExists(email, phoneNumber);
    if (existe.email) throw correoTomado();
    if (existe.phoneNumber) throw telefonoTomado();
  }

  /** La cuenta de acceso, sin contraseña: la crea la persona con el enlace del correo. */
  private async crearCuentaDeAcceso(
    dto: CreateCompanyAdminDto,
  ): Promise<string> {
    try {
      const cuenta = await this.firebaseAuth.createUser({
        email: dto.email,
        displayName: dto.fullName,
      });
      return cuenta.uid;
    } catch (error) {
      const codigo = errorCode(error);
      if (codigo === 'auth/email-already-exists') throw correoTomado();
      if (codigo === 'auth/invalid-email') {
        throw new BadRequestException(
          'El correo del administrador no tiene un formato válido',
        );
      }
      this.logger.error(
        `Alta de administrador: Firebase rechazó la cuenta: ${errorMessage(error)}`,
      );
      throw firebaseNoDisponible();
    }
  }

  /** Una carrera por el correo o el teléfono responde su 409; el resto sube como vino. */
  private async traducirFalla(
    error: unknown,
    dto: CreateCompanyAdminDto,
  ): Promise<unknown> {
    if (!unicaDeUsuarioViolada(error)) return error;
    const existe = await this.users
      .checkUserExists(dto.email, dto.phoneNumber)
      .catch(() => null);
    return existe?.phoneNumber && !existe.email
      ? telefonoTomado()
      : correoTomado();
  }

  /** Quién, a quién y por qué, dentro de la transacción del cambio (sin correos ni teléfonos). */
  private async auditar(
    manager: EntityManager,
    distributorId: string,
    userId: string,
    cambio: CambioDeAdministrador,
    motivo: string,
  ): Promise<void> {
    await AuditoriaDeDatos.registrar(manager, {
      actionTypeId:
        cambio === 'created'
          ? AuditActionTypeId.CREATE
          : AuditActionTypeId.UPDATE,
      entity: 'CompanyAdmin',
      recordId: userId,
      distributorId,
      details: [
        {
          field: 'action',
          oldValue: null,
          newValue: ACCION_EN_LA_AUDITORIA[cambio],
        },
        { field: 'reason', oldValue: null, newValue: motivo },
      ],
    });
  }

  /** Ya confirmado el cambio: la bandeja de la empresa. Best-effort. */
  private avisarALaEmpresa(
    distributorId: string,
    userId: string,
    cambio: CambioDeAdministrador,
    nombre: string,
    motivo: string,
  ): void {
    pedirAvisoAlAdmin(this.eventos, this.logger, {
      distributorId,
      kind: TIPO_DE_AVISO_DE_ADMINISTRADOR,
      title: tituloDelAviso(this.plataforma().name, cambio),
      body: cuerpoDelAviso(nombre, motivo),
      link: { entity: 'user', id: userId },
      dedupeKey: `platform-admin-change:${userId}:${randomUUID()}`,
    });
  }

  private plataforma(): ConfiguracionDePlataforma {
    return (
      this.config.get<ConfiguracionDePlataforma>('plataforma') ??
      leerConfiguracionDePlataforma(process.env)
    );
  }
}
