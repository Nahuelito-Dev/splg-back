import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DataSource, EntityManager } from 'typeorm';
import { AdminService } from '../../admin/admin.service';
import { CashSeedListener } from '../../cash/application/cash-seed.listener';
import { RoleType } from '../../common/constants/role-type.enum';
import { CODIGOS_DE_ERROR, conCodigo } from '../../common/errors/con-codigo';
import { errorCode, errorMessage } from '../../common/errors/error-message';
import { hashDeBody } from '../../common/interceptors/idempotency.interceptor';
import { CoverageZoneService } from '../../coverage-zone/coverage-zone.service';
import { Distributor } from '../../distributor/entities/distributor.entity';
import { ConfigurableProcess } from '../../distributor/entities/module-config.entity';
import {
  DistribuidoraCreadaEvent,
  EVENTO_DISTRIBUIDORA_CREADA,
} from '../../distributor/events/distribuidora-creada.event';
import { ModuleConfigService } from '../../distributor/module-config.service';
import { contrasteInsuficiente } from '../../distributor/theme/distributor-theme.service';
import {
  generarTema,
  type FallaDeContraste,
  type TemaGenerado,
} from '../../distributor/theme/generador-de-tema';
import { EmailService } from '../../email/email.service';
import { EmployeeService } from '../../employee/employee.service';
import { JobPositionSeedListener } from '../../employee/job-position-seed.listener';
import { FirebaseAuthPort } from '../../firebase/ports/firebase-auth.port';
import { FleetPlanSeedListener } from '../../fleet/fleet-plan-seed.listener';
import { GasCylinderService } from '../../gascylinder/gascylinder.service';
import { RedisService } from '../../redis/redis.service';
import { RoleService } from '../../role/role.service';
import { WarehouseSeedListener } from '../../stock/application/warehouse-seed.listener';
import { UsersService } from '../../users/users.service';
import { LeadCommandsService } from '../../lead/application/lead-commands.service';
import { moduloDesconocido } from '../access/errores';
import {
  CATALOGO_DE_MODULOS,
  esModulo,
  MODULOS,
  type ModuloKey,
} from '../modules/catalogo-de-modulos';
import type { LimitesDelPlan } from '../modules/entities/platform-plan.entity';
import { SubscriptionStatus } from '../modules/entities/distributor-subscription.entity';
import { ModulosDeLaEmpresaRepository } from '../modules/modulos-de-la-empresa.repository';
import {
  PlatformTemplate,
  PlatformTemplateKind,
} from '../templates/entities/platform-template.entity';
import {
  plantillaInvalida,
  PlatformTemplatesService,
} from '../templates/platform-templates.service';
import type {
  CatalogTemplatePayloadDto,
  CoverageZonesTemplatePayloadDto,
  ProcessParamsTemplatePayload,
} from '../templates/template-payload';
import type {
  CreateOnboardingDto,
  OnboardingConflictDto,
  OnboardingHistoryResponseDto,
  OnboardingOptionsDto,
  OnboardingResultDto,
  OnboardingValidationDto,
  ValidateOnboardingDto,
} from './dto/onboarding.dto';
import {
  OnboardingRunStatus,
  type PlantillaAplicada,
} from './entities/onboarding-run.entity';
import {
  cerrojoDelAlta,
  OnboardingCleanupService,
} from './onboarding-cleanup.service';

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Vigencia inicial del cerrojo de la clave; se renueva mientras el alta corre. */
const CERROJO_MS = 30_000;

/** Motivo de las excepciones de módulo que deja el alta (queda en la fila y en la auditoría). */
export const MOTIVO_DE_MODULO_DEL_ALTA =
  'Definido en el alta guiada de la empresa';

const LARGO_MAXIMO_DEL_ERROR = 300;

interface FilaDePlan {
  plan_code: string;
  trial_days: number | null;
}

interface FilaDeAlta {
  onboarding_id: string;
  idempotency_key: string;
  orphan_firebase_uid: string | null;
  distributor_id: string | null;
  status: OnboardingRunStatus;
  request_hash: string;
  request: PedidoGuardado;
  templates_applied: PlantillaAplicada[];
  admin_user_id: string | null;
  error: string | null;
  created_by: string;
  created_by_name: string | null;
  created_at: Date | string;
}

/** Lo que queda en `onboarding_run.request` (el cuerpo validado; no hay contraseñas). */
interface PedidoGuardado {
  leadId?: string;
  company: { name: string; slug: string };
  firstAdmin: { email: string };
  plan: { code: string };
}

/** Un conflicto con el estado HTTP que le corresponde en el alta. */
interface Conflicto extends OnboardingConflictDto {
  status: 400 | 409;
  /** El 400 de contraste lleva la medición y la sugerencia. */
  falla?: FallaDeContraste;
}

/** Lo que el alta necesita ya resuelto antes de crear nada. */
interface AltaVerificada {
  plan: FilaDePlan;
  plantillas: PlatformTemplate[];
  tema: TemaGenerado | null;
}

function claveRequerida(): BadRequestException {
  return conCodigo(
    BadRequestException,
    400,
    'Falta el encabezado Idempotency-Key: el alta lo exige para no crear la empresa dos veces',
    CODIGOS_DE_ERROR.IDEMPOTENCY_KEY_REQUIRED,
  );
}

function claveInvalida(): BadRequestException {
  return conCodigo(
    BadRequestException,
    400,
    'Idempotency-Key debe ser un UUID v4 válido',
    CODIGOS_DE_ERROR.IDEMPOTENCY_KEY_INVALID,
  );
}

function claveConOtrosDatos(): ConflictException {
  return conCodigo(
    ConflictException,
    409,
    'Esa clave de idempotencia ya se usó para dar de alta otra empresa: usá una clave nueva',
    CODIGOS_DE_ERROR.IDEMPOTENCY_KEY_REUSED,
  );
}

function altaEnCurso(): ConflictException {
  return conCodigo(
    ConflictException,
    409,
    'Hay otra alta en curso con la misma clave de idempotencia: reintentá en unos segundos',
    CODIGOS_DE_ERROR.IDEMPOTENCY_IN_PROGRESS,
  );
}

function slugTomado(): ConflictException {
  return conCodigo(
    ConflictException,
    409,
    'Ya hay una empresa con ese identificador (slug)',
    CODIGOS_DE_ERROR.DISTRIBUTOR_SLUG_TAKEN,
  );
}

function correoTomado(): ConflictException {
  return conCodigo(
    ConflictException,
    409,
    'Ese correo ya tiene una cuenta: el primer administrador necesita un correo sin cuenta',
    CODIGOS_DE_ERROR.EMAIL_ALREADY_REGISTERED,
  );
}

function firebaseNoDisponible(): BadGatewayException {
  return conCodigo(
    BadGatewayException,
    502,
    'No se pudo crear la cuenta del primer administrador: el servicio de cuentas no respondió. No se creó nada; reintentá en unos minutos',
    CODIGOS_DE_ERROR.FIREBASE_UNAVAILABLE,
  );
}

/** La excepción HTTP de un conflicto, con su `code` (y el detalle del contraste). */
function aExcepcion(c: Conflicto): HttpException {
  if (c.falla) return contrasteInsuficiente(c.falla);
  if (c.code === CODIGOS_DE_ERROR.TEMPLATE_INVALID) {
    return plantillaInvalida([`${c.field}: ${c.message}`]);
  }
  return conCodigo(
    c.status === 409 ? ConflictException : BadRequestException,
    c.status,
    c.message,
    c.code,
  );
}

/** La respuesta de un alta ya completa. */
function aResultado(fila: FilaDeAlta): OnboardingResultDto {
  return {
    onboardingId: fila.onboarding_id,
    distributorId: fila.distributor_id as string,
    slug: fila.request.company.slug,
    adminUserId: fila.admin_user_id as string,
    applied: fila.templates_applied,
  };
}

/** La restricción única que violó un insert del alta: de la empresa o del usuario. */
function unicaViolada(error: unknown): 'slug' | 'correo' | null {
  if (typeof error !== 'object' || error === null) return null;
  const { code, table } = error as Record<string, unknown>;
  if (code !== '23505') return null;
  if (table === 'distributor') return 'slug';
  if (table === 'user') return 'correo';
  return null;
}

/**
 * Alta guiada de una empresa (DISENO-PLATAFORMA-ORIXTECH §5.4). Todo o nada:
 *
 * 1. Se verifica lo pedido sin crear nada (slug, correo, plan, plantillas,
 *    módulos y tema): los mismos controles de `validate`.
 * 2. Se registra el intento (`pending`) y se crea la cuenta de Firebase del
 *    primer administrador, sin contraseña; su uid se anota en el intento
 *    apenas Firebase lo devuelve. Es un servicio externo: va antes de la
 *    transacción y sin locks de la base tomados.
 * 3. En UNA transacción: empresa, suscripción con la foto del plan, datos base
 *    (caja, depósito, puestos, planes de flota), usuario, perfil y legajo del
 *    administrador, copia de las plantillas, excepciones de módulo, tema,
 *    correo con el enlace para crear la contraseña y el intento `completed`.
 * 4. Si la transacción falla, se borra la cuenta del paso 2 por su uid (nunca
 *    una que no haya creado esta llamada) y el intento queda `failed`. Si el
 *    borrado falla o el proceso se cae a mitad de camino, la cuenta queda
 *    anotada y la borra la limpieza programada (`OnboardingCleanupService`).
 *
 * Idempotente por `Idempotency-Key`: la misma clave con el mismo cuerpo
 * devuelve el alta ya hecha; con otro cuerpo, 409 (aunque la anterior haya
 * fallado). Un alta fallida no creó nada: con el mismo cuerpo se reintenta.
 */
@Injectable()
export class OnboardingService {
  private readonly logger = new Logger(OnboardingService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly redis: RedisService,
    private readonly firebaseAuth: FirebaseAuthPort,
    private readonly plantillas: PlatformTemplatesService,
    private readonly roles: RoleService,
    private readonly users: UsersService,
    private readonly admins: AdminService,
    private readonly employees: EmployeeService,
    private readonly garrafas: GasCylinderService,
    private readonly zonas: CoverageZoneService,
    private readonly configs: ModuleConfigService,
    private readonly modulos: ModulosDeLaEmpresaRepository,
    private readonly correos: EmailService,
    private readonly cajas: CashSeedListener,
    private readonly depositos: WarehouseSeedListener,
    private readonly puestos: JobPositionSeedListener,
    private readonly planesDeFlota: FleetPlanSeedListener,
    private readonly eventos: EventEmitter2,
    private readonly limpieza: OnboardingCleanupService,
    private readonly leads: LeadCommandsService,
  ) {}

  /** `POST /v3/platform/onboarding/validate`: los conflictos de lo cargado, sin crear nada. */
  async validar(dto: ValidateOnboardingDto): Promise<OnboardingValidationDto> {
    if (dto.leadId) await this.leads.validarConvertible(dto.leadId);
    const { conflictos } = await this.verificar(dto, true);
    return {
      valid: conflictos.length === 0,
      conflicts: conflictos.map(({ field, code, message }) => ({
        field,
        code,
        message,
      })),
    };
  }

  /** `POST /v3/platform/onboarding`. */
  async crear(
    dto: CreateOnboardingDto,
    idempotencyKey: string | undefined,
    actorUserId: string,
  ): Promise<OnboardingResultDto> {
    if (!idempotencyKey) throw claveRequerida();
    if (!UUID_V4.test(idempotencyKey)) throw claveInvalida();
    const clave = idempotencyKey.toLowerCase();
    const pedido = JSON.parse(JSON.stringify(dto)) as PedidoGuardado;
    const huella = hashDeBody(pedido);

    const previa = await this.altaPrevia(clave, huella);
    if (previa?.status === OnboardingRunStatus.COMPLETED) {
      return aResultado(previa);
    }

    const resultado = await this.redis.withLock(
      cerrojoDelAlta(clave),
      CERROJO_MS,
      async () => {
        // Entre la lectura y el cerrojo otra request pudo terminar el alta.
        const fila = await this.altaPrevia(clave, huella);
        if (fila?.status === OnboardingRunStatus.COMPLETED) {
          return aResultado(fila);
        }
        return this.ejecutar(dto, pedido, clave, huella, actorUserId, fila);
      },
    );
    if (!resultado.obtenido) throw altaEnCurso();
    return resultado.valor;
  }

  /** `GET /v3/platform/onboarding/options`: los planes vigentes con sus módulos y el catálogo de módulos. */
  async opciones(): Promise<OnboardingOptionsDto> {
    const planes = await this.dataSource.query<
      Array<{
        plan_code: string;
        name: string;
        trial_days: number | null;
        limits: LimitesDelPlan;
        modules: string[];
      }>
    >(
      `SELECT p."plan_code", p."name", p."trial_days", p."limits",
              COALESCE(array_agg(m."module_key" ORDER BY m."module_key") FILTER (WHERE m."module_key" IS NOT NULL), '{}') AS modules
         FROM "platform_plan" p
         LEFT JOIN "platform_plan_module" m ON m."plan_code" = p."plan_code"
        WHERE p."deleted_at" IS NULL
        GROUP BY p."plan_code"
        ORDER BY (p."trial_days" IS NULL), p."monthly_price", p."plan_code"`,
    );
    return {
      plans: planes.map((p) => ({
        code: p.plan_code,
        name: p.name,
        trialDays: p.trial_days,
        limits: p.limits,
        modules: MODULOS.filter((m) => p.modules.includes(m)),
      })),
      modules: MODULOS.map((key) => ({
        key,
        label: CATALOGO_DE_MODULOS[key].label,
      })),
    };
  }

  /** `GET /v3/platform/onboarding`: las altas, de la más nueva a la más vieja. */
  async historial(
    limit: number,
    offset: number,
  ): Promise<OnboardingHistoryResponseDto> {
    const [filas, [cuenta]] = await Promise.all([
      this.dataSource.query<FilaDeAlta[]>(
        `SELECT o."onboarding_id", o."distributor_id", o."status", o."request", o."templates_applied",
                o."error", o."created_by", u."full_name" AS created_by_name, o."created_at"
           FROM "onboarding_run" o
           LEFT JOIN "user" u ON u."user_id" = o."created_by"
          ORDER BY o."created_at" DESC, o."onboarding_id" DESC
          LIMIT $1 OFFSET $2`,
        [limit, offset],
      ),
      this.dataSource.query<Array<{ total: number }>>(
        'SELECT count(*)::int AS total FROM "onboarding_run"',
      ),
    ]);
    return {
      data: filas.map((f) => ({
        onboardingId: f.onboarding_id,
        status: f.status,
        distributorId: f.distributor_id,
        companyName: f.request.company.name,
        slug: f.request.company.slug,
        planCode: f.request.plan.code,
        firstAdminEmail: f.request.firstAdmin.email,
        applied: f.templates_applied,
        error: f.error,
        createdBy: {
          id: f.created_by,
          name: f.created_by_name?.trim() || 'Administrador general',
        },
        createdAt: new Date(f.created_at),
      })),
      total: cuenta.total,
      limit,
      offset,
    };
  }

  /**
   * El alta registrada con esa clave, en el estado que esté, o `null` si no
   * hay. La misma clave con otro cuerpo es 409, aunque el alta haya fallado:
   * una clave se reintenta sólo con el mismo cuerpo.
   */
  private async altaPrevia(
    clave: string,
    huella: string,
  ): Promise<FilaDeAlta | null> {
    const [fila] = await this.dataSource.query<FilaDeAlta[]>(
      `SELECT "onboarding_id", "idempotency_key", "distributor_id", "status", "request_hash", "request",
              "templates_applied", "admin_user_id", "orphan_firebase_uid", "created_at"
         FROM "onboarding_run" WHERE "idempotency_key" = $1`,
      [clave],
    );
    if (!fila) return null;
    if (fila.request_hash.trim() !== huella) throw claveConOtrosDatos();
    return fila;
  }

  private async ejecutar(
    dto: CreateOnboardingDto,
    pedido: PedidoGuardado,
    clave: string,
    huella: string,
    actorUserId: string,
    previa: FilaDeAlta | null,
  ): Promise<OnboardingResultDto> {
    // Un intento sin terminar con esta clave: o sigue en otra instancia o se
    // cayó y lo cierra la limpieza programada.
    if (previa?.status === OnboardingRunStatus.PENDING) throw altaEnCurso();
    const { conflictos, alta } = await this.verificar(dto, false);
    if (conflictos.length > 0) throw aExcepcion(conflictos[0]);
    if (dto.leadId) await this.leads.validarConvertible(dto.leadId);
    const rol = await this.roles.findByType(RoleType.ADMIN);
    if (!alta || !rol) {
      throw new InternalServerErrorException(
        'No se pudo preparar el alta: falta el plan o el rol de administrador',
      );
    }
    // El reintento de una fallida que dejó su cuenta: primero se borra esa
    // (tiene el mismo correo). Si no se puede, no se crea otra.
    if (
      previa?.orphan_firebase_uid &&
      (await this.limpieza.limpiar({
        ...previa,
        email: previa.request.firstAdmin.email,
      })) === 'kept'
    ) {
      throw firebaseNoDisponible();
    }

    const intento = await this.registrarIntento(
      clave,
      huella,
      pedido,
      actorUserId,
    );

    let uid: string;
    try {
      uid = await this.crearCuenta(dto);
    } catch (error) {
      await this.registrarFalla(intento, error);
      throw error;
    }

    let resultado: OnboardingResultDto;
    try {
      await this.dataSource.query(
        `UPDATE "onboarding_run" SET "orphan_firebase_uid" = $2, "updated_at" = now()
          WHERE "onboarding_id" = $1 AND "status" = 'pending'`,
        [intento, uid],
      );
      resultado = await this.dataSource.transaction((manager) =>
        this.altaEn(manager, {
          dto,
          intento,
          actorUserId,
          uid,
          roleId: rol.roleId,
          alta,
        }),
      );
    } catch (error) {
      const traducido = this.traducir(error);
      // La cuenta queda anotada y la borra el único camino que lo hace con el
      // lock del uid (la limpieza): así nadie la liga mientras se borra. Si
      // ahora no se puede, la toma la próxima corrida.
      await this.registrarFalla(intento, traducido, uid);
      await this.limpieza
        .limpiar({
          onboarding_id: intento,
          idempotency_key: clave,
          status: OnboardingRunStatus.FAILED,
          orphan_firebase_uid: uid,
          email: null,
          created_at: new Date(),
        })
        .catch((falla: unknown) =>
          this.logger.error(
            `Alta guiada: la cuenta ${uid} queda para la limpieza programada: ${errorMessage(falla)}`,
          ),
        );
      throw traducido;
    }

    // Los datos base ya están: el evento queda para efectos posteriores.
    this.eventos.emit(
      EVENTO_DISTRIBUIDORA_CREADA,
      new DistribuidoraCreadaEvent(resultado.distributorId, true),
    );
    return resultado;
  }

  /**
   * Los controles que no crean nada. `consultarFirebase`: `validate` pregunta
   * si el correo ya tiene cuenta; el alta no, porque lo decide el `createUser`.
   */
  private async verificar(
    dto: ValidateOnboardingDto,
    consultarFirebase: boolean,
  ): Promise<{ conflictos: Conflicto[]; alta: AltaVerificada | null }> {
    const conflictos: Conflicto[] = [];

    if (dto.company && (await this.slugEnUso(dto.company.slug))) {
      conflictos.push({
        field: 'company.slug',
        code: CODIGOS_DE_ERROR.DISTRIBUTOR_SLUG_TAKEN,
        message: 'Ya hay una empresa con ese identificador (slug)',
        status: 409,
      });
    }

    if (
      dto.firstAdmin &&
      (await this.correoEnUso(dto.firstAdmin.email, consultarFirebase))
    ) {
      conflictos.push({
        field: 'firstAdmin.email',
        code: CODIGOS_DE_ERROR.EMAIL_ALREADY_REGISTERED,
        message:
          'Ese correo ya tiene una cuenta: el primer administrador necesita un correo sin cuenta',
        status: 409,
      });
    }

    let plan: FilaDePlan | undefined;
    if (dto.plan) {
      [plan] = await this.dataSource.query<FilaDePlan[]>(
        'SELECT "plan_code", "trial_days" FROM "platform_plan" WHERE "plan_code" = $1 AND "deleted_at" IS NULL',
        [dto.plan.code],
      );
      if (!plan) {
        conflictos.push({
          field: 'plan.code',
          code: CODIGOS_DE_ERROR.PLAN_NOT_FOUND,
          message: 'El plan no existe o está dado de baja',
          status: 400,
        });
      } else if (dto.plan.trialDays !== undefined && plan.trial_days === null) {
        conflictos.push({
          field: 'plan.trialDays',
          code: CODIGOS_DE_ERROR.TRIAL_DAYS_NOT_ALLOWED,
          message: 'Los días de prueba sólo corresponden al plan de prueba',
          status: 400,
        });
      }
    }

    const { plantillas, noAplicables } = await this.plantillas.paraElAlta(
      dto.templates ?? {},
    );
    for (const { field, message } of noAplicables) {
      conflictos.push({
        field,
        code: CODIGOS_DE_ERROR.TEMPLATE_INVALID,
        message,
        status: 400,
      });
    }

    for (const [modulo, valor] of Object.entries(dto.modules ?? {})) {
      if (!esModulo(modulo) || typeof valor !== 'boolean') {
        conflictos.push({
          field: `modules.${modulo}`,
          code: CODIGOS_DE_ERROR.MODULE_UNKNOWN,
          message: esModulo(modulo)
            ? 'El valor del módulo tiene que ser true o false'
            : moduloDesconocido().message,
          status: 400,
        });
      }
    }

    let tema: TemaGenerado | null = null;
    if (dto.theme) {
      tema = generarTema(dto.theme.primaryColor, dto.theme.accentColor ?? null);
      const [falla] = tema.failures;
      if (falla) {
        conflictos.push({
          field: `theme.${falla.field}`,
          code: CODIGOS_DE_ERROR.THEME_CONTRAST_INSUFFICIENT,
          message: contrasteInsuficiente(falla).message,
          status: 400,
          falla,
        });
      }
    }

    return { conflictos, alta: plan ? { plan, plantillas, tema } : null };
  }

  /** El slug es único también contra las empresas dadas de baja (lo exige el índice). */
  private async slugEnUso(slug: string): Promise<boolean> {
    const filas = await this.dataSource.query<unknown[]>(
      'SELECT 1 FROM "distributor" WHERE "slug" = $1 LIMIT 1',
      [slug],
    );
    return filas.length > 0;
  }

  private async correoEnUso(
    email: string,
    consultarFirebase: boolean,
  ): Promise<boolean> {
    const { email: enLaBase } = await this.users.checkUserExists(email);
    if (enLaBase || !consultarFirebase) return enLaBase;
    try {
      await this.firebaseAuth.getUserByEmail(email);
      return true;
    } catch (error) {
      // «No existe» es la respuesta esperada; si Firebase no contesta, `validate`
      // no lo da por tomado: lo resuelve el alta.
      if (errorCode(error) !== 'auth/user-not-found') {
        this.logger.warn(
          `No se pudo consultar el correo en Firebase: ${errorMessage(error)}`,
        );
      }
      return false;
    }
  }

  /**
   * Registra el intento `pending` antes de crear la cuenta y devuelve su id.
   * Una fallida con la misma clave y el mismo cuerpo (y sin cuenta pendiente
   * de borrar) se reusa y su fecha pasa a ser la del reintento: la limpieza
   * sólo adopta por correo cuentas creadas desde ahí; cualquier otra fila con la clave es 409.
   */
  private async registrarIntento(
    clave: string,
    huella: string,
    pedido: PedidoGuardado,
    actorUserId: string,
  ): Promise<string> {
    const [fila] = await this.dataSource.query<
      Array<{ onboarding_id: string }>
    >(
      `INSERT INTO "onboarding_run"
         ("idempotency_key", "request_hash", "status", "request", "created_by")
       VALUES ($1, $2, 'pending', $3::jsonb, $4)
       ON CONFLICT ("idempotency_key") DO UPDATE
         SET "status" = 'pending', "request" = EXCLUDED."request",
             "created_by" = EXCLUDED."created_by", "error" = NULL,
             "created_at" = now(), "updated_at" = now()
         WHERE "onboarding_run"."status" = 'failed'
           AND "onboarding_run"."request_hash" = EXCLUDED."request_hash"
           AND "onboarding_run"."orphan_firebase_uid" IS NULL
       RETURNING "onboarding_id"`,
      [clave, huella, JSON.stringify(pedido), actorUserId],
    );
    if (fila) return fila.onboarding_id;
    // Otra request cambió la fila entre la lectura y acá: con otro cuerpo es
    // 409 de clave reusada; si no, sigue en curso.
    await this.altaPrevia(clave, huella);
    throw altaEnCurso();
  }

  /** La cuenta del primer administrador, sin contraseña: la crea él con el enlace del correo. */
  private async crearCuenta(dto: CreateOnboardingDto): Promise<string> {
    try {
      const cuenta = await this.firebaseAuth.createUser({
        email: dto.firstAdmin.email,
        displayName: dto.firstAdmin.fullName,
      });
      return cuenta.uid;
    } catch (error) {
      const codigo = errorCode(error);
      if (codigo === 'auth/email-already-exists') throw correoTomado();
      if (codigo === 'auth/invalid-email') {
        throw new BadRequestException(
          'El correo del primer administrador no tiene un formato válido',
        );
      }
      this.logger.error(
        `Alta guiada: Firebase rechazó la cuenta: ${errorMessage(error)}`,
      );
      throw firebaseNoDisponible();
    }
  }

  /** `true` si la cuenta quedó borrada. Sólo por el uid que creó esta llamada. */

  /** Una carrera que ganó otra alta (mismo slug o correo) responde su 409; el resto sube como vino. */
  private traducir(error: unknown): unknown {
    const unica = unicaViolada(error);
    if (unica === 'slug') return slugTomado();
    if (unica === 'correo') return correoTomado();
    return error;
  }

  private async altaEn(
    manager: EntityManager,
    c: {
      dto: CreateOnboardingDto;
      intento: string;
      actorUserId: string;
      uid: string;
      roleId: string;
      alta: AltaVerificada;
    },
  ): Promise<OnboardingResultDto> {
    const { dto, alta, actorUserId } = c;
    const { company, firstAdmin } = dto;

    const empresas = manager.getRepository(Distributor);
    const { distributorId } = await empresas.save(
      empresas.create({
        name: company.name,
        slug: company.slug,
        legalName: company.legalName ?? null,
        taxId: company.taxId ?? null,
        email: company.email ?? null,
        phone: company.phone ?? null,
        plan: alta.plan.plan_code,
      }),
    );

    if (dto.leadId) {
      await this.leads.convertirDesdeAlta(manager, {
        leadId: dto.leadId,
        distributorId,
        onboardingId: c.intento,
        actorUserId,
      });
    }

    // La suscripción nació con el alta de la empresa (trigger): acá toma el
    // plan elegido, con su foto, y el estado de prueba si corresponde.
    const enPrueba = alta.plan.trial_days !== null;
    await manager.query(
      `UPDATE "distributor_subscription"
          SET "plan_code" = $2, "plan_snapshot" = plataforma_foto_del_plan($2),
              "status" = $3,
              "trial_ends_at" = CASE WHEN $4::int IS NULL THEN NULL ELSE now() + make_interval(days => $4::int) END,
              "updated_at" = now()
        WHERE "distributor_id" = $1`,
      [
        distributorId,
        alta.plan.plan_code,
        enPrueba ? SubscriptionStatus.TRIAL : SubscriptionStatus.ACTIVE,
        enPrueba ? (dto.plan.trialDays ?? alta.plan.trial_days) : null,
      ],
    );

    await this.cajas.sembrar(manager, distributorId);
    await this.depositos.sembrar(manager, distributorId);
    await this.puestos.sembrar(manager, distributorId);
    await this.planesDeFlota.sembrar(manager, distributorId);

    const usuario = await this.users.crearEnTransaccion(manager, {
      email: firstAdmin.email,
      fullName: firstAdmin.fullName,
      firebaseUid: c.uid,
      roleId: c.roleId,
    });
    // Sin rol del personal: la base le pone el de sistema de la empresa.
    await this.admins.crearPerfil(manager, usuario.userId, distributorId);
    await this.employees.crearParaUsuario(manager, {
      rol: RoleType.ADMIN,
      distributorId,
      userId: usuario.userId,
      fullName: firstAdmin.fullName,
    });

    const aplicadas: PlantillaAplicada[] = [];
    for (const plantilla of alta.plantillas) {
      aplicadas.push({
        kind: plantilla.kind,
        templateId: plantilla.templateId,
        name: plantilla.name,
        version: plantilla.version,
        created: await this.copiar(
          manager,
          plantilla,
          distributorId,
          actorUserId,
        ),
      });
    }

    await this.excepcionesDeModulo(
      manager,
      distributorId,
      dto.modules ?? {},
      actorUserId,
    );

    if (dto.theme && alta.tema) {
      await manager.query(
        `INSERT INTO "distributor_theme"
           ("distributor_id", "primary_color", "accent_color", "display_name", "tokens", "contrast", "version", "updated_by")
         VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, 1, $7)`,
        [
          distributorId,
          dto.theme.primaryColor,
          dto.theme.accentColor ?? null,
          dto.theme.displayName ?? null,
          JSON.stringify(alta.tema.tokens),
          JSON.stringify(alta.tema.contrast),
          actorUserId,
        ],
      );
    }

    await this.correos.encolarAltaDeEmpresa(manager, {
      to: firstAdmin.email,
      displayName: firstAdmin.fullName,
      companyName: company.name,
      slug: company.slug,
      distributorId,
      recipientUserId: usuario.userId,
    });

    // El intento pasa a completo sólo si sigue en curso con esta cuenta: si
    // la limpieza lo cerró mientras tanto, esta transacción se deshace entera.
    const [completadas] = await manager.query<
      [Array<{ onboarding_id: string }>, number]
    >(
      `UPDATE "onboarding_run"
          SET "status" = 'completed', "distributor_id" = $2, "templates_applied" = $3::jsonb,
              "admin_user_id" = $4, "orphan_firebase_uid" = NULL, "error" = NULL, "updated_at" = now()
        WHERE "onboarding_id" = $1 AND "status" = 'pending' AND "orphan_firebase_uid" = $5
      RETURNING "onboarding_id"`,
      [
        c.intento,
        distributorId,
        JSON.stringify(aplicadas),
        usuario.userId,
        c.uid,
      ],
    );
    if (completadas.length === 0) throw altaEnCurso();

    return {
      onboardingId: c.intento,
      distributorId,
      slug: company.slug,
      adminUserId: usuario.userId,
      applied: aplicadas,
    };
  }

  /**
   * Copia el contenido de la plantilla a filas de la empresa, con el servicio
   * dueño de cada recurso. Son filas normales: no guardan referencia a la
   * plantilla. Devuelve cuántas creó.
   */
  private async copiar(
    manager: EntityManager,
    plantilla: PlatformTemplate,
    distributorId: string,
    actorUserId: string,
  ): Promise<number> {
    switch (plantilla.kind) {
      case PlatformTemplateKind.CATALOG: {
        const { items } =
          plantilla.payload as unknown as CatalogTemplatePayloadDto;
        for (const item of items) {
          await this.garrafas.crearEn(
            manager,
            { ...item, stock: 0 },
            distributorId,
          );
        }
        return items.length;
      }
      case PlatformTemplateKind.COVERAGE_ZONES: {
        const { zones } =
          plantilla.payload as unknown as CoverageZonesTemplatePayloadDto;
        for (const zona of zones) {
          await this.zonas.crearEn(manager, zona, distributorId);
        }
        return zones.length;
      }
      case PlatformTemplateKind.PROCESS_PARAMS: {
        const procesos = Object.entries(
          (plantilla.payload as unknown as ProcessParamsTemplatePayload)
            .processes,
        );
        for (const [proceso, parametros] of procesos) {
          await this.configs.guardar(
            distributorId,
            proceso as ConfigurableProcess,
            { ...parametros },
            actorUserId,
            manager,
          );
        }
        return procesos.length;
      }
    }
  }

  /** Sólo lo que se aparta del plan deja excepción: lo que coincide no es una decisión. */
  private async excepcionesDeModulo(
    manager: EntityManager,
    distributorId: string,
    pedidos: Record<string, boolean>,
    actorUserId: string,
  ): Promise<void> {
    const claves = Object.keys(pedidos) as ModuloKey[];
    if (claves.length === 0) return;
    const [fila] = await manager.query<Array<{ modules: string[] }>>(
      `SELECT "plan_snapshot" -> 'modules' AS modules FROM "distributor_subscription" WHERE "distributor_id" = $1`,
      [distributorId],
    );
    for (const moduleKey of claves) {
      const enabled = pedidos[moduleKey];
      if (fila.modules.includes(moduleKey) === enabled) continue;
      await this.modulos.guardarExcepcionEn(manager, {
        distributorId,
        moduleKey,
        enabled,
        reason: MOTIVO_DE_MODULO_DEL_ALTA,
        expiresAt: null,
        actorUserId,
      });
    }
  }

  /**
   * Cierra el intento como fallido, con la cuenta que no se pudo borrar (si
   * hay) para la limpieza programada. Fuera de la transacción (que ya se
   * deshizo) y sin lanzar: no puede tapar el error que le llega a quien pidió
   * el alta. Si no se puede escribir, el intento queda `pending` con su uid y
   * lo cierra la limpieza. No pisa un alta completa.
   */
  private async registrarFalla(
    intento: string,
    error: unknown,
    uidHuerfano: string | null = null,
  ): Promise<void> {
    const codigo =
      error instanceof HttpException
        ? (error.getResponse() as { code?: string }).code
        : undefined;
    const texto = (codigo ?? errorMessage(error)).slice(
      0,
      LARGO_MAXIMO_DEL_ERROR,
    );
    try {
      await this.dataSource.query(
        `UPDATE "onboarding_run"
            SET "status" = 'failed', "error" = $2, "orphan_firebase_uid" = $3, "updated_at" = now()
          WHERE "onboarding_id" = $1 AND "status" = 'pending'`,
        [intento, texto, uidHuerfano],
      );
    } catch (fallo) {
      this.logger.error(
        `Alta guiada: no se pudo registrar el alta fallida: ${errorMessage(fallo)}`,
      );
    }
  }
}
