import type { AutorizarEnTransaccion } from '../common/permisos/autoridad-sobre-cuentas';
import {
  assertQuedaQuienGestioneRoles,
  bloquearGestoresDeRoles,
  contarGestoresDeRoles,
} from '../common/permisos/gestores-de-roles';
import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ConflictException,
  HttpException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { asegurarUidVinculable } from '../firebase/vinculo-de-uid';
import { InjectRepository } from '@nestjs/typeorm';
import {
  Repository,
  DataSource,
  Brackets,
  EntityManager,
  In,
  IsNull,
} from 'typeorm';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { User } from './entities/user.entity';
import {
  ChoferDadoDeBajaEvent,
  EVENTO_CHOFER_DADO_DE_BAJA,
} from '../delivery/events/chofer-dado-de-baja.event';
import {
  ChoferRestauradoEvent,
  EVENTO_CHOFER_RESTAURADO,
} from '../delivery/events/chofer-restaurado.event';
import {
  EVENTO_USUARIO_RESTAURADO,
  UsuarioRestauradoEvent,
} from './events/usuario-restaurado.event';
import {
  EVENTO_USUARIO_DADO_DE_BAJA,
  UsuarioDadoDeBajaEvent,
} from './events/usuario-dado-de-baja.event';
import { cerrarSesionesDeLaCuenta } from '../auth/sesion/cerrar-sesiones-de-la-cuenta';
import { MotivoDeCierreDeSesion } from '../auth/sesion/entities/user-session.entity';
import { withTransactionRetry } from '../common/utils/with-transaction-retry';
import { UpdateUserDto } from './dto/update-user.dto';
import { sinIndefinidos } from '../common/utils/sin-indefinidos.util';
import { QueryUsersDto } from './dto/query-users.dto';
import { QueryRemovedUsersDto } from './dto/query-removed-users.dto';
import { ConfigService } from '@nestjs/config';
import { bloquearCuentaParaBaja } from '../common/locks/cuenta-lock';
import { FirebaseAuthPort } from '../firebase/ports/firebase-auth.port';

import { traducirErrorDeBase } from '../common/errors/db-exceptions';
import { errorCode, errorMessage } from '../common/errors/error-message';
import { auditContext } from '../audit/data/audit-context';
import { RoleType } from '../common/constants/role-type.enum';
import { MessageResponseDto } from '../common/dtos/message-response.dto';
import {
  BloqueoDeUsuarioDto,
  UsuarioExisteDto,
} from './dto/usuarios-response.dto';
import type { RemovedUserItemDto } from './dto/removed-users-response.dto';
import { usuarioDeLaDistribuidora } from '../common/tenancy/pertenencia';
import { emailIgualA, normalizarEmail } from '../common/utils/email.util';
import { bloquearChoferes } from '../common/locks/chofer-lock';
import { CODIGOS_DE_ERROR, conCodigo } from '../common/errors/con-codigo';
import { TopesDelPlanService } from '../platform/access/topes-del-plan.service';
import { Delivery } from '../delivery/entities/delivery.entity';
import { Customer } from '../customer/entities/customer.entity';
import { UserAddress } from '../user-address/entities/user-address.entity';
import { OrderLookupService } from '../order/lookup/order-lookup.service';
import { RedisService } from '../redis/redis.service';
import {
  AccesoRevocadoEvent,
  EVENTO_ACCESO_REVOCADO,
  type MotivoAccesoRevocado,
} from '../common/events/acceso-revocado.event';

/** Intentos para deshabilitar la cuenta de Firebase tras una baja, y la espera entre uno y otro. */
const INTENTOS_DESHABILITAR_CUENTA = 3;
const ESPERA_ENTRE_INTENTOS_MS = 200;

/** Cuánto del usuario se carga al identificar una sesión. */
export type PerfilDeSesion = 'completo' | 'liviano';

const RELACIONES_DE_SESION: Record<PerfilDeSesion, readonly string[]> = {
  completo: [
    'role',
    'customer',
    'customer.declaredCylinderType',
    'delivery',
    'cars',
    'addresses',
    'admins',
  ],
  liviano: ['role', 'admins', 'delivery'],
};

/** SQLSTATE de una restricción única violada. */
const UNICO_VIOLADO = '23505';

function codigoDeLaBase(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const propio = errorCode(error);
  if (propio) return propio;
  return 'driverError' in error ? errorCode(error.driverError) : undefined;
}

/** Lo que el alta guarda en la fila del usuario. */
export interface DatosDeUsuarioNuevo {
  email: string;
  fullName: string;
  /** Sin teléfono sólo el primer admin del alta guiada: lo completa después. */
  phoneNumber?: string;
  firebaseUid: string;
  roleId: string;
}

interface FilaDeUsuarioDadoDeBaja {
  id: string;
  full_name: string | null;
  email: string | null;
  phone_number: string | null;
  role: RoleType.DELIVERY | RoleType.ADMIN;
  photo_key: string | null;
  removed_at: Date;
  removed_by_id: string | null;
  removed_by_full_name: string | null;
  employee_id: string | null;
  plan_has_capacity: boolean;
  restore_conflict: boolean;
}

/**
 * La regla de conflicto al restaurar: otra cuenta activa con el mismo correo
 * (sin distinguir mayúsculas) o el mismo teléfono. La usan `restore` y el
 * listado de bajas (`canRestore`), para que no se contradigan.
 */
function cuentaActivaConElMismoContacto(
  userId: string,
  email: string,
  phone: string,
): string {
  return `SELECT 1 FROM "user" otra
        WHERE otra.user_id <> ${userId} AND otra."deletedAt" IS NULL
          AND ((${email}::text IS NOT NULL AND lower(otra.email) = lower(${email}))
            OR (${phone}::text IS NOT NULL AND otra.phone_number = ${phone}))`;
}

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,

    private readonly dataSource: DataSource,
    private readonly config: ConfigService,
    private readonly firebaseAuth: FirebaseAuthPort,
    private readonly eventos: EventEmitter2,
    private readonly orderLookup: OrderLookupService,
    private readonly redisService: RedisService,
    private readonly topes: TopesDelPlanService,
  ) {}

  /**
   * El correo y el teléfono tienen que estar libres, también entre los dados
   * de baja (la restricción única los sigue contando). Se controla antes de
   * crear la cuenta en Firebase: un duplicado no llega a crear nada.
   */
  async assertDisponible(email: string, phoneNumber: string): Promise<void> {
    const existente = await this.userRepository.findOne({
      where: [{ email: emailIgualA(email) }, { phoneNumber }],
      withDeleted: true,
      select: { userId: true },
    });
    if (existente) {
      throw new ConflictException('Email o teléfono ya en uso');
    }
  }

  /**
   * La fila del usuario, dentro de la transacción del alta. Con el lock del
   * uid tomado (`asegurarUidVinculable`): si la limpieza del alta guiada borró
   * esa cuenta mientras tanto, 409 y no se crea la fila.
   */
  async crearEnTransaccion(
    manager: EntityManager,
    datos: DatosDeUsuarioNuevo,
  ): Promise<User> {
    await asegurarUidVinculable(manager, this.redisService, datos.firebaseUid);
    const repo = manager.getRepository(User);
    return repo.save(
      repo.create({
        ...datos,
        emailVerified: false,
        phoneVerified: false,
        blocked: false,
      }),
    );
  }

  /**
   * Lista usuarios. Con `distributorId` (admin de empresa, o super admin en
   * modo soporte) sólo los de esa distribuidora: sus choferes, sus admins y los
   * clientes que le compraron (H-66). Sin él (el super admin fuera de soporte),
   * la versión de plataforma: sólo las cuentas del panel (super admins y admins
   * de empresa), nunca clientes ni choferes (D7).
   */
  async findAll(
    paginationDto: QueryUsersDto,
    distributorId?: string | null,
  ): Promise<{ users: User[]; maxUsers: number }> {
    const { limit = 10, offset = 0, term, role } = paginationDto;

    const queryBuilder = this.userRepository
      .createQueryBuilder('user')
      .leftJoinAndSelect('user.role', 'role')
      .leftJoinAndSelect('user.customer', 'customer')
      .leftJoinAndSelect(
        'customer.declaredCylinderType',
        'declaredCylinderType',
      )
      .leftJoinAndSelect('user.delivery', 'delivery')
      .orderBy('user.createdAt', 'DESC')
      // Desempate: con la misma fecha la paginación no repite ni saltea filas.
      .addOrderBy('user.userId', 'ASC')
      .take(limit)
      .skip(offset);

    if (distributorId) {
      queryBuilder.andWhere(usuarioDeLaDistribuidora('user.userId'), {
        distributorId,
      });
    } else {
      queryBuilder.andWhere('role.type IN (:...cuentasDePlataforma)', {
        cuentasDePlataforma: [RoleType.SUPER_ADMIN, RoleType.ADMIN],
      });
    }

    if (role) {
      queryBuilder.andWhere('role.type = :role', { role });
    }

    if (term) {
      queryBuilder.andWhere(
        new Brackets((qb) => {
          qb.where('user.email ILIKE :term', { term: `%${term}%` })
            .orWhere('user.fullName ILIKE :term', { term: `%${term}%` })
            .orWhere('user.phoneNumber ILIKE :term', { term: `%${term}%` });
        }),
      );
    }

    const [users, total] = await queryBuilder.getManyAndCount();

    return {
      users,
      maxUsers: total,
    };
  }

  /**
   * Bajas lógicas de choferes y administradores de una empresa. La consulta
   * trae el actor de la baja desde la auditoría de datos, que es la fuente
   * inmutable del hecho, y el legajo que la baja desligó mediante
   * `employee.user_removal`.
   */
  async findRemoved(
    query: QueryRemovedUsersDto,
    distributorId: string,
  ): Promise<{
    items: Array<RemovedUserItemDto & { planHasCapacity: boolean }>;
    total: number;
    page: number;
    limit: number;
  }> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const offset = (page - 1) * limit;
    const roles = query.role
      ? [query.role]
      : [RoleType.DELIVERY, RoleType.ADMIN];
    const search = query.search?.trim();
    const pattern = search ? `%${search.replace(/[\\%_]/g, '\\$&')}%` : null;
    const filters = search
      ? `AND (u.full_name ILIKE $3 ESCAPE E'\\\\' OR u.email ILIKE $3 ESCAPE E'\\\\' OR u.phone_number ILIKE $3 ESCAPE E'\\\\')`
      : '';
    const baseParams: unknown[] = [distributorId, roles];
    if (pattern) baseParams.push(pattern);
    const position = baseParams.length;
    const where = `u."deletedAt" IS NOT NULL
      AND r.type = ANY($2::text[])
      AND COALESCE(d.distributor_id, ad.distributor_id) = $1
      ${filters}`;
    const [rows, count] = await Promise.all([
      this.dataSource.query<FilaDeUsuarioDadoDeBaja[]>(
        `SELECT u.user_id AS id, u.full_name, u.email, u.phone_number,
                r.type::text AS role, u.photo_key, u."deletedAt" AS removed_at,
                baja.user_id AS removed_by_id, autor.full_name AS removed_by_full_name,
                e.employee_id,
                CASE r.type::text
                  WHEN 'delivery' THEN COALESCE(
                    (s.plan_snapshot -> 'limits' ->> 'maxDrivers') IS NULL OR
                    (SELECT count(*) FROM delivery activo
                       JOIN "user" ua ON ua.user_id = activo.user_id AND ua."deletedAt" IS NULL
                      WHERE activo.distributor_id = d.distributor_id AND activo."deletedAt" IS NULL)
                    < (s.plan_snapshot -> 'limits' ->> 'maxDrivers')::int,
                    true)
                  WHEN 'admin' THEN COALESCE(
                    (s.plan_snapshot -> 'limits' ->> 'maxAdmins') IS NULL OR
                    (SELECT count(*) FROM admin activo
                       JOIN "user" ua ON ua.user_id = activo.user_id AND ua."deletedAt" IS NULL
                       JOIN role ra ON ra.role_id = ua.role_id AND ra.type = 'admin'
                      WHERE activo.distributor_id = ad.distributor_id)
                    < (s.plan_snapshot -> 'limits' ->> 'maxAdmins')::int,
                    true)
                END AS plan_has_capacity,
                EXISTS (${cuentaActivaConElMismoContacto('u.user_id', 'u.email', 'u.phone_number')}) AS restore_conflict
           FROM "user" u
           JOIN role r ON r.role_id = u.role_id
           LEFT JOIN delivery d ON d.user_id = u.user_id AND r.type = 'delivery'
           LEFT JOIN admin ad ON ad.user_id = u.user_id AND r.type = 'admin'
           LEFT JOIN employee e ON e.distributor_id = COALESCE(d.distributor_id, ad.distributor_id)
             AND e.user_removal ->> 'userId' = u.user_id::text AND e."deletedAt" IS NULL
           LEFT JOIN distributor_subscription s ON s.distributor_id = COALESCE(d.distributor_id, ad.distributor_id)
           LEFT JOIN LATERAL (
             SELECT a.user_id FROM audit a
              WHERE a.entity = 'User' AND a.record_id = u.user_id::text
                AND a.action_type_id = 3
              ORDER BY a.created_at DESC, a.audit_id DESC LIMIT 1
           ) baja ON true
           LEFT JOIN "user" autor ON autor.user_id = baja.user_id
          WHERE ${where}
          ORDER BY u."deletedAt" DESC, u.user_id ASC
          LIMIT $${position + 1} OFFSET $${position + 2}`,
        [...baseParams, limit, offset],
      ),
      this.dataSource.query<Array<{ total: string }>>(
        `SELECT count(*)::text AS total FROM "user" u
           JOIN role r ON r.role_id = u.role_id
           LEFT JOIN delivery d ON d.user_id = u.user_id AND r.type = 'delivery'
           LEFT JOIN admin ad ON ad.user_id = u.user_id AND r.type = 'admin'
          WHERE ${where}`,
        baseParams,
      ),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        fullName: row.full_name,
        email: row.email,
        phoneNumber: row.phone_number,
        role: row.role,
        removedAt: row.removed_at,
        removedBy: row.removed_by_id
          ? { id: row.removed_by_id, fullName: row.removed_by_full_name }
          : null,
        employeeId: row.employee_id,
        canRestore: !row.restore_conflict,
        restoreBlockedReason: row.restore_conflict
          ? 'USER_RESTORE_CONFLICT'
          : null,
        planHasCapacity: row.plan_has_capacity,
      })),
      total: Number(count[0]?.total ?? 0),
      page,
      limit,
    };
  }

  /**
   * Si el usuario es de la distribuidora: chofer o admin de ella, o cliente
   * que le compró. Un super admin no es de ninguna.
   */
  async perteneceA(userId: string, distributorId: string): Promise<boolean> {
    const cantidad = await this.userRepository
      .createQueryBuilder('user')
      .where('user.userId = :userId', { userId })
      .andWhere(usuarioDeLaDistribuidora('user.userId'), { distributorId })
      .getCount();
    return cantidad > 0;
  }

  /** El usuario sin relaciones, o null. Para confirmar que existe. */
  findById(id: string): Promise<User | null> {
    return this.userRepository.findOne({ where: { userId: id } });
  }

  async findOne(id: string): Promise<User> {
    const user = await this.userRepository.findOne({
      where: { userId: id },
      relations: [
        'role',
        'customer',
        'customer.declaredCylinderType',
        'delivery',
        'cars',
        'addresses',
      ],
    });

    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }

    return user;
  }

  /**
   * El usuario con su rol y la distribuidora de su perfil de staff (si
   * aplica), nada más. Para el handshake de los sockets: `findOneByEmail`
   * trae seis relaciones, varias colecciones grandes (`cars`, `addresses`),
   * que en cada conexión es caro y no se usa. `admins`/`delivery` son 1-a-uno
   * o 1-a-pocos: las necesita `SocketIdentityService` para resolver la
   * distribuidora del staff y armar la sala del admin por tenant.
   */
  findOneWithRoleByEmail(email: string): Promise<User | null> {
    return this.userRepository.findOne({
      where: { email: emailIgualA(email) },
      relations: ['role', 'admins', 'delivery'],
    });
  }

  async findOneByEmail(email: string): Promise<User> {
    const user = await this.userRepository.findOne({
      where: { email: emailIgualA(email) },
      relations: [
        'role',
        'customer',
        'customer.declaredCylinderType',
        'delivery',
        'cars',
        'addresses',
        'admins',
      ],
    });

    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }

    return user;
  }

  /**
   * El usuario activo de una sesión, por el `uid` de Firebase o por correo, o
   * `null`. `completo` trae lo mismo que `findOneByEmail` (lo que el guard
   * necesita para resolver el tenant y lo que devuelve `auth/me`); `liviano`,
   * lo de `findOneWithRoleByEmail` (handshake de los sockets).
   */
  findParaSesion(
    criterio: { firebaseUid: string } | { email: string },
    perfil: PerfilDeSesion,
  ): Promise<User | null> {
    return this.userRepository.findOne({
      where:
        'firebaseUid' in criterio
          ? { firebaseUid: criterio.firebaseUid }
          : { email: emailIgualA(criterio.email) },
      relations: [...RELACIONES_DE_SESION[perfil]],
    });
  }

  /**
   * Guarda el `uid` de Firebase de un usuario que todavía no tiene ninguno.
   * Nunca pisa uno ya guardado: la condición `firebase_uid IS NULL` va en el
   * mismo `UPDATE`, así que dos requests a la vez vinculan una sola vez. Si el
   * `uid` ya es de otra fila (también de una dada de baja), la restricción
   * única lo rechaza. Devuelve si quedó vinculado por esta llamada.
   *
   * Corre en una transacción a nombre del propio usuario: el guard todavía no
   * abrió el contexto de auditoría, y el cambio es de su cuenta.
   */
  async vincularFirebaseUid(
    userId: string,
    firebaseUid: string,
  ): Promise<boolean> {
    try {
      const resultado = await auditContext.run(
        { userId, ip: null, distributorId: null },
        () =>
          this.dataSource.transaction(async (manager) => {
            await asegurarUidVinculable(
              manager,
              this.redisService,
              firebaseUid,
            );
            return manager.update(
              User,
              { userId, firebaseUid: IsNull() },
              { firebaseUid },
            );
          }),
      );
      return resultado.affected === 1;
    } catch (error) {
      if (
        error instanceof HttpException &&
        (error.getResponse() as { code?: string }).code ===
          CODIGOS_DE_ERROR.FIREBASE_ACCOUNT_DELETED
      ) {
        this.logger.warn(
          `La cuenta de Firebase ${firebaseUid} se borró: no se vincula a ${userId}`,
        );
        return false;
      }
      if (codigoDeLaBase(error) !== UNICO_VIOLADO) throw error;
      this.logger.warn(
        `El uid de Firebase ${firebaseUid} ya es de otra cuenta: no se vincula a ${userId}`,
      );
      return false;
    }
  }

  /** Deja `email_verified` en `true` si todavía no lo estaba. */
  async marcarEmailVerificado(userId: string): Promise<void> {
    await this.userRepository.update(
      { userId, emailVerified: false },
      { emailVerified: true },
    );
  }

  findOneByPhone(phoneNumber: string): Promise<User | null> {
    return this.userRepository.findOne({
      where: { phoneNumber },
      relations: [
        'role',
        'customer',
        'customer.declaredCylinderType',
        'delivery',
        'addresses',
      ],
    });
  }

  /**
   * `autorizar`: la regla sobre la cuenta de otro (quién pide puede editarla),
   * repetida como primera operación de la transacción que escribe. La
   * contraseña se cambia antes en Firebase, que no es transaccional: ver
   * `ENTREGA` de la tanda de seguridad (sobre otro admin sólo la cambia el
   * super admin, que no depende de rangos).
   */
  async update(
    id: string,
    updateUserDto: UpdateUserDto,
    autorizar?: AutorizarEnTransaccion,
  ): Promise<User> {
    const { password } = updateUserDto;
    // El teléfono es único (también entre las cuentas dadas de baja).
    if (updateUserDto.phone_number !== undefined) {
      const otro = await this.userRepository.findOne({
        where: { phoneNumber: updateUserDto.phone_number },
        withDeleted: true,
      });
      if (otro && otro.userId !== id) {
        throw new ConflictException('Ya existe un usuario con ese teléfono');
      }
    }
    // Campo por campo: el cuerpo va en snake_case y la entidad en camelCase.
    const user = await this.userRepository.preload({
      userId: id,
      ...sinIndefinidos({
        fullName: updateUserDto.full_name,
        phoneNumber: updateUserDto.phone_number,
        blocked: updateUserDto.blocked,
      }),
    });

    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }

    // La contraseña vive en el proveedor de identidad, no en la base: antes se
    // descartaba en silencio y el panel informaba un cambio que no ocurría
    // (H-75).
    if (password && !user.firebaseUid) {
      throw new ConflictException(
        'El usuario no tiene cuenta de acceso: no se le puede cambiar la contraseña',
      );
    }

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    let claveCambiadaEnFirebase = false;

    try {
      if (autorizar) await autorizar(queryRunner.manager);
      // Bloquear por acá es lo mismo que por `toggleBlockUser`: misma regla.
      if (updateUserDto.blocked === true) {
        const objetivo = await queryRunner.manager.findOne(User, {
          where: { userId: id },
          relations: ['role', 'admins'],
        });
        if (objetivo) {
          await this.asegurarQueQuedaAdministrador(
            queryRunner.manager,
            objetivo,
          );
        }
      }
      await queryRunner.manager.save(user);
      // Bloquear o cambiar la clave de otro cierra sus sesiones abiertas, en la
      // misma transacción que lo guarda.
      if (updateUserDto.blocked === true || password) {
        await cerrarSesionesDeLaCuenta(
          queryRunner.manager,
          user.userId,
          updateUserDto.blocked === true
            ? MotivoDeCierreDeSesion.BLOCKED
            : MotivoDeCierreDeSesion.PASSWORD_CHANGED,
        );
      }
      // La contraseña se cambia al final, con los controles ya pasados y lo
      // demás guardado: si algo falla antes, no queda cambiada. Si falla
      // Firebase, se revierte la base.
      if (password && user.firebaseUid) {
        await this.cambiarContraseña(user.firebaseUid, password);
        claveCambiadaEnFirebase = true;
      }
      await queryRunner.commitTransaction();
      await queryRunner.release();
      if (updateUserDto.blocked === true) {
        this.avisarAccesoRevocado(user.userId, 'bloqueo');
      }
      // Con la base ya confirmada, los refresh tokens de Firebase.
      if (user.firebaseUid && (updateUserDto.blocked === true || password)) {
        await this.firebaseAuth.revokeRefreshTokensSafe(
          user.firebaseUid,
          this.logger,
        );
      }

      return user;
    } catch (error) {
      await queryRunner.rollbackTransaction();
      await queryRunner.release();
      // Firebase no es transaccional: si la clave ya cambió allá y el commit
      // falló, el cierre de sesiones se revirtió con la base. Se repite fuera
      // de la transacción (idempotente); si también falla, queda en el log.
      if (claveCambiadaEnFirebase)
        await this.cerrarSesionesTrasClave(user.userId);
      return this.handleDBExceptions(error);
    }
  }

  private async cerrarSesionesTrasClave(userId: string): Promise<void> {
    try {
      await this.dataSource.transaction((manager) =>
        cerrarSesionesDeLaCuenta(
          manager,
          userId,
          MotivoDeCierreDeSesion.PASSWORD_CHANGED,
        ),
      );
    } catch (error) {
      this.logger.error(
        `La clave de ${userId} cambió en Firebase pero no se pudieron cerrar sus sesiones: ${errorMessage(error)}`,
      );
    }
  }

  /**
   * El correo nuevo de un usuario, que vuelve a quedar sin verificar. Sólo
   * para `EmailService.changeEmail`, que antes lo cambió en el proveedor de
   * identidad con el token de la persona: nunca por `PATCH /users/:id`.
   */
  async cambiarEmail(id: string, email: string): Promise<void> {
    // Con `save` y no `update`: sólo así TypeORM anuncia el cambio y queda
    // en la auditoría de datos con el correo anterior.
    const user = await this.userRepository.findOneBy({ userId: id });
    if (!user) return;
    user.email = normalizarEmail(email);
    user.emailVerified = false;
    await this.userRepository.save(user);
  }

  private async cambiarContraseña(uid: string, password: string) {
    try {
      await this.firebaseAuth.updateUser(uid, { password });
    } catch (error) {
      this.logger.error(`No se pudo cambiar la contraseña de ${uid}`, error);
      throw new BadRequestException('No se pudo cambiar la contraseña');
    }
  }

  /**
   * El rol del usuario y la distribuidora de su perfil, o null si no tiene
   * (clientes y super administradores). Para decidir si un admin de empresa
   * puede modificarlo.
   */
  async findAlcance(
    id: string,
  ): Promise<{ rol: string | undefined; distributorId: string | null }> {
    const user = await this.userRepository.findOne({
      where: { userId: id },
      relations: ['role', 'delivery', 'admins'],
    });
    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }
    return {
      rol: user.role?.type,
      distributorId:
        user.delivery?.distributorId ?? user.admins?.[0]?.distributorId ?? null,
    };
  }

  /**
   * Baja lógica (H-74): el usuario, su perfil de cliente o chofer y sus
   * direcciones quedan con `deletedAt` y dejan de aparecer. Nada se borra:
   * los pedidos, pagos y calificaciones siguen apuntando a él y la auditoría
   * conserva quién era. Su cuenta de Firebase se deshabilita (no se borra):
   * no puede volver a entrar, y el correo sigue ocupado.
   *
   * Sus vehículos NO se dan de baja (revisión de vehículo en uso): la flota
   * es de la distribuidora, no del usuario (`cars` ya no tiene `cascade` en
   * la entidad). Si tenía perfil de chofer: se rechaza con 409 mientras tenga
   * pedidos aceptados o en camino (quedarían sin quien los entregue), y se
   * libera el vehículo que tenía en uso DENTRO de la misma transacción, por
   * el evento `chofer.dado-de-baja` que escucha `VehicleReleaseOnBajaListener`
   * (así `users` no depende de `car`, CONVENCIONES §4): si la liberación
   * falla, la baja se revierte.
   *
   * Un administrador activo no se da de baja si es el último de su
   * distribuidora (o el último super administrador): 409. Se evalúa dentro de
   * la transacción y con un lock por distribuidora, así dos bajas simultáneas
   * no la saltean, venga la baja por `/users` o por `/admin`.
   */
  async remove(
    id: string,
    opciones: {
      rechazarConPedidosEnCurso?: boolean;
      /** La regla sobre la cuenta de otro, dentro de la transacción de la baja. */
      autorizar?: AutorizarEnTransaccion;
    } = {},
  ): Promise<MessageResponseDto> {
    const user = await this.userRepository.findOne({
      where: { userId: id },
      relations: ['customer', 'delivery', 'addresses', 'role', 'admins'],
    });
    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }

    // Orden de locks: chofer (y usuario) primero, legajo después. Un choque
    // (deadlock, 40P01) se reintenta; agotados los intentos sale como 409.
    await withTransactionRetry(
      () =>
        this.dataSource.transaction(async (manager) => {
          // Antes que cualquier otro lock: sobre un admin toma los de la
          // empresa en el orden de siempre (bajas y después roles).
          if (opciones.autorizar) await opciones.autorizar(manager);
          // La cuenta del cliente se bloquea ANTES que cualquier otra fila:
          // un pedido que se está creando termina antes del conteo, y el que
          // llega después ve la baja (`cuenta-lock`). Si otra baja propia
          // ganó la carrera, no hay nada más que hacer.
          if (opciones.rechazarConPedidosEnCurso) {
            const cuenta = await bloquearCuentaParaBaja(manager, user.userId);
            if (cuenta.deBaja) return;
          }
          await this.asegurarQueQuedaAdministrador(manager, user);
          if (user.delivery) {
            // Con el chofer bloqueado: una aceptación o asignación en curso
            // termina antes del conteo, y la que llega después ve la baja.
            await bloquearChoferes(manager, [user.delivery.deliveryId]);
            const pedidos = await this.orderLookup.countActiveByDelivery(
              user.delivery.deliveryId,
              manager,
            );
            if (pedidos > 0) {
              throw new ConflictException(
                `El chofer tiene ${pedidos} pedido(s) en curso: cancelalos o reasignalos antes de darlo de baja`,
              );
            }
          }

          if (opciones.rechazarConPedidosEnCurso) {
            const pedidos = await this.orderLookup.countActiveByCustomer(
              user.userId,
              manager,
            );
            if (pedidos > 0) {
              throw new ConflictException(
                `Tenés ${pedidos} pedido(s) en curso: esperá a que se entreguen o cancelalos antes de dar de baja tu cuenta`,
              );
            }
          }

          await manager.softRemove(user);
          await cerrarSesionesDeLaCuenta(
            manager,
            user.userId,
            MotivoDeCierreDeSesion.REMOVED,
          );

          if (user.delivery) {
            await this.eventos.emitAsync(
              EVENTO_CHOFER_DADO_DE_BAJA,
              new ChoferDadoDeBajaEvent(user.delivery.deliveryId, manager),
            );
          }
          // Después del chofer: el orden de locks es usuario/chofer y recién
          // después el legajo (el mismo que sigue el egreso del empleado).
          await this.eventos.emitAsync(
            EVENTO_USUARIO_DADO_DE_BAJA,
            new UsuarioDadoDeBajaEvent(user.userId, manager),
          );
        }),
      { context: 'baja de usuario' },
    );

    this.avisarAccesoRevocado(user.userId, 'baja');

    // Recién con la baja confirmada sale del radar de despacho. Si Redis
    // falla la baja ya está hecha: se registra, no se revierte.
    if (user.delivery) {
      try {
        await this.redisService.removeDriver(user.userId);
      } catch (error) {
        this.logger.error(
          `Chofer ${user.delivery.deliveryId} dado de baja, pero no se pudo sacar del radar de despacho: ${errorMessage(error)}`,
        );
      }
    }

    // Sin fila vigente el acceso ya lo rechaza; deshabilitar la cuenta es la
    // segunda barrera. Si Firebase falla la baja igual quedó hecha: se
    // reintenta y, si no hay caso, queda registrado con qué cuenta hay que
    // deshabilitar a mano.
    if (user.firebaseUid) {
      await this.deshabilitarCuenta(id, user.firebaseUid);
    }

    return MessageResponseDto.of('Usuario dado de baja');
  }

  /**
   * No dejar a una distribuidora (ni a la plataforma) sin administrador
   * activo: activo es sin baja, sin bloqueo y con el rol del perfil. Vale para
   * la baja y para el bloqueo. Primero toma el lock del ámbito y recién
   * después lee el estado del destino y cuenta a los demás, así dos bajas o
   * bloqueos simultáneos se ven entre sí. Un administrador ya bloqueado no
   * cuenta, así que darlo de baja no cambia nada. En una distribuidora tampoco
   * puede quedar sin nadie que gestione los roles del personal (F37,
   * `common/permisos/gestores-de-roles.ts`). Lectura cruda de `admin`, la
   * misma excepción de `common/tenancy/pertenencia.ts`.
   */
  private async asegurarQueQuedaAdministrador(
    manager: EntityManager,
    user: User,
  ): Promise<void> {
    const perfil = user.admins?.[0];
    const tipo = user.role?.type;
    if (
      !perfil ||
      (tipo !== String(RoleType.ADMIN) && tipo !== String(RoleType.SUPER_ADMIN))
    ) {
      return;
    }
    const esSuper = tipo === String(RoleType.SUPER_ADMIN);
    const ambito = esSuper ? 'super' : (perfil.distributorId ?? 'sin-empresa');
    await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `admin-baja:${ambito}`,
    ]);
    const estado: { blocked: boolean }[] = await manager.query(
      `SELECT blocked FROM "user" WHERE user_id = $1 AND "deletedAt" IS NULL`,
      [user.userId],
    );
    if (estado.length === 0 || estado[0].blocked) return;
    // Una distribuidora dada de baja ya no necesita quien la administre: su
    // último administrador puede irse (lo da de baja el super admin).
    if (!esSuper && perfil.distributorId) {
      const distribuidora: { eliminada: boolean }[] = await manager.query(
        `SELECT "deletedAt" IS NOT NULL AS eliminada FROM distributor WHERE distributor_id = $1`,
        [perfil.distributorId],
      );
      if (distribuidora[0]?.eliminada) return;
    }
    const filas: { n: string }[] = await manager.query(
      `SELECT count(*) AS n FROM admin a
         JOIN "user" u ON u.user_id = a.user_id AND u."deletedAt" IS NULL AND u.blocked = false
         JOIN role r ON r.role_id = u.role_id AND r.type = $1
        WHERE a.user_id <> $2 AND a.distributor_id IS NOT DISTINCT FROM $3::uuid`,
      [tipo, user.userId, esSuper ? null : perfil.distributorId],
    );
    if (Number(filas[0].n) === 0) {
      throw new ConflictException(
        esSuper
          ? 'Es el último super administrador activo: dá de alta o desbloqueá a otro antes'
          : 'Es el último administrador activo de la distribuidora: dá de alta o desbloqueá a otro antes',
      );
    }
    // Y que quede alguien que pueda gestionar los roles del personal (F37).
    // El lock de roles va después del de bajas, el orden de todos lados.
    if (!esSuper && perfil.distributorId) {
      await bloquearGestoresDeRoles(manager, perfil.distributorId, {
        yaTieneElDeBajas: true,
      });
      assertQuedaQuienGestioneRoles(
        await contarGestoresDeRoles(manager, perfil.distributorId),
        await contarGestoresDeRoles(manager, perfil.distributorId, user.userId),
      );
    }
  }

  /**
   * El rol y la distribuidora de una cuenta, también si está dada de baja
   * (para decidir quién puede restaurarla). 404 si no existe.
   */
  async findAlcanceDeBaja(id: string): Promise<{
    rol: string | undefined;
    distributorId: string | null;
    deletedAt: Date | null;
  }> {
    const user = await this.userRepository.findOne({
      where: { userId: id },
      withDeleted: true,
      relations: ['role', 'delivery', 'admins'],
    });
    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }
    return {
      rol: user.role?.type,
      distributorId:
        user.delivery?.distributorId ?? user.admins?.[0]?.distributorId ?? null,
      deletedAt: user.deletedAt ?? null,
    };
  }

  /** `perteneceA`, pero también para una cuenta dada de baja. */
  async perteneceADeBaja(
    userId: string,
    distributorId: string,
  ): Promise<boolean> {
    const cantidad = await this.userRepository
      .createQueryBuilder('user')
      .withDeleted()
      .where('user.userId = :userId', { userId })
      .andWhere(usuarioDeLaDistribuidora('user.userId'), { distributorId })
      .getCount();
    return cantidad > 0;
  }

  /**
   * Deshace la baja de una cuenta y devuelve todo lo que la baja apagó: el
   * usuario y los perfiles que dio de baja con él (cliente, chofer,
   * direcciones: los de la misma fecha), el legajo (vuelve como estaba y
   * vinculado a la cuenta, por `usuario.restaurado`) y el vehículo que liberó
   * (por `chofer.restaurado`). El radar de despacho no se toca: el chofer
   * vuelve a él cuando su app informa su posición.
   *
   * La base va en UNA transacción: si el chofer o el administrador pasa el tope
   * del plan de su empresa (`PLAN_LIMIT_REACHED`, con el lock de la empresa), o
   * su correo o teléfono ya los usa otra cuenta activa (`USER_RESTORE_CONFLICT`),
   * nada cambia. La cuenta de Firebase, que la baja deshabilitó (no borró), se
   * habilita DESPUÉS del commit, para no sostener los locks durante una llamada
   * de red; si el proveedor falla, la restauración se deshace en otra
   * transacción y la respuesta es 503 (`AUTH_PROVIDER_UNAVAILABLE`): se puede
   * reintentar.
   */
  async restore(
    id: string,
    opciones: { autorizar?: AutorizarEnTransaccion } = {},
  ): Promise<User> {
    const user = await this.userRepository.findOne({
      where: { userId: id },
      withDeleted: true,
      relations: ['role', 'delivery', 'admins'],
    });
    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }
    if (!user.deletedAt) {
      throw this.noEstaDadoDeBaja();
    }
    const bajaAt = user.deletedAt;

    await withTransactionRetry(
      () =>
        this.dataSource.transaction(async (manager) => {
          // El lock del plan va PRIMERO, como en el alta: la regla sobre la cuenta
          // de un admin toma después el de roles de la empresa, y el orden tiene
          // que ser el mismo en todos lados para no cerrar un ciclo.
          const tipo = user.role?.type;
          if (tipo === String(RoleType.DELIVERY) && user.delivery) {
            await this.topes.asegurarLugar(
              manager,
              user.delivery.distributorId,
              RoleType.DELIVERY,
            );
          }
          const perfilAdmin = user.admins?.[0];
          if (tipo === String(RoleType.ADMIN) && perfilAdmin?.distributorId) {
            await this.topes.asegurarLugar(
              manager,
              perfilAdmin.distributorId,
              RoleType.ADMIN,
            );
          }
          if (opciones.autorizar) await opciones.autorizar(manager);
          // El usuario se bloquea y se vuelve a mirar: dos restauraciones
          // iguales a la vez, o una baja nueva, se ven entre sí.
          const estado: { deleted: boolean }[] = await manager.query(
            `SELECT "deletedAt" IS NOT NULL AS deleted FROM "user" WHERE user_id = $1 FOR UPDATE`,
            [id],
          );
          if (!estado[0]?.deleted) throw this.noEstaDadoDeBaja();

          await this.assertSinConflictoAlRestaurar(manager, user);

          // Los perfiles que la baja dio de baja con él comparten su fecha
          // (una sola transacción): los que se dieron de baja antes, por
          // separado, no vuelven.
          const conLaMismaBaja =
            '"user_id" = :id AND "deletedAt" = (SELECT "deletedAt" FROM "user" WHERE "user_id" = :id)';
          for (const perfil of [Delivery, Customer, UserAddress]) {
            await manager
              .createQueryBuilder()
              .restore()
              .from(perfil)
              .where(conLaMismaBaja, { id })
              .execute();
          }
          await manager.restore(User, id);

          if (user.delivery) {
            await this.eventos.emitAsync(
              EVENTO_CHOFER_RESTAURADO,
              new ChoferRestauradoEvent(
                user.delivery.deliveryId,
                bajaAt,
                manager,
              ),
            );
          }
          await this.eventos.emitAsync(
            EVENTO_USUARIO_RESTAURADO,
            new UsuarioRestauradoEvent(id, manager),
          );
        }),
      { context: 'restauración de usuario' },
    );

    if (user.firebaseUid) {
      await this.habilitarCuentaOCompensar(id, user.firebaseUid);
    }
    return this.findOne(id);
  }

  /**
   * Habilita la cuenta de Firebase ya con la restauración confirmada. Si falla,
   * la deshace (en otra transacción) y responde 503: sin cuenta de acceso
   * habilitada, restaurar no sirve y no puede quedar a medias.
   */
  private async habilitarCuentaOCompensar(
    userId: string,
    firebaseUid: string,
  ): Promise<void> {
    let faltaEnElProveedor = false;
    try {
      await this.firebaseAuth.updateUser(firebaseUid, { disabled: false });
      return;
    } catch (error) {
      faltaEnElProveedor = errorCode(error) === 'auth/user-not-found';
      this.logger.error(
        `No se pudo habilitar la cuenta de Firebase ${firebaseUid} al restaurar el usuario ${userId}: ${errorMessage(error)}`,
      );
    }
    try {
      await this.deshacerRestauracion(userId);
    } catch (error) {
      this.logger.error(
        `El usuario ${userId} quedó RESTAURADO en la base con su cuenta de Firebase ${firebaseUid} deshabilitada: darlo de baja de nuevo o habilitarla a mano. Causa: ${errorMessage(error)}`,
      );
    }
    if (faltaEnElProveedor) {
      throw conCodigo(
        ConflictException,
        409,
        'La cuenta de acceso ya no existe en el proveedor de autenticación: no se puede restaurar. Reintentar no lo arregla; hay que dar de alta una cuenta nueva.',
        CODIGOS_DE_ERROR.AUTH_ACCOUNT_MISSING,
      );
    }
    throw conCodigo(
      ServiceUnavailableException,
      503,
      'No se pudo habilitar la cuenta de acceso. La cuenta sigue dada de baja: reintentá en unos minutos.',
      CODIGOS_DE_ERROR.AUTH_PROVIDER_UNAVAILABLE,
    );
  }

  /**
   * El deshacer de una restauración: la misma baja de siempre (usuario,
   * perfiles, vehículo y legajo por sus eventos) pero sin las condiciones de una
   * baja nueva (el último administrador, los pedidos en curso): se vuelve al
   * estado de antes, que ya era una baja válida.
   */
  private async deshacerRestauracion(userId: string): Promise<void> {
    await withTransactionRetry(
      () =>
        this.dataSource.transaction(async (manager) => {
          const user = await manager.getRepository(User).findOne({
            where: { userId },
            relations: ['customer', 'delivery', 'addresses'],
          });
          if (!user) return;
          await manager.query(
            `SELECT 1 FROM "user" WHERE user_id = $1 FOR UPDATE`,
            [userId],
          );
          if (user.delivery) {
            await this.eventos.emitAsync(
              EVENTO_CHOFER_DADO_DE_BAJA,
              new ChoferDadoDeBajaEvent(user.delivery.deliveryId, manager),
            );
          }
          await manager.softRemove(user);
          await this.eventos.emitAsync(
            EVENTO_USUARIO_DADO_DE_BAJA,
            new UsuarioDadoDeBajaEvent(userId, manager, true),
          );
        }),
      { context: 'deshacer la restauración de un usuario' },
    );
  }

  private noEstaDadoDeBaja(): ConflictException {
    return conCodigo(
      ConflictException,
      409,
      'El usuario no está dado de baja',
      CODIGOS_DE_ERROR.USER_NOT_DELETED,
    );
  }

  /** El correo y el teléfono no pueden estar en uso por otra cuenta activa. */
  private async assertSinConflictoAlRestaurar(
    manager: EntityManager,
    user: User,
  ): Promise<void> {
    const filas: unknown[] = await manager.query(
      `${cuentaActivaConElMismoContacto('$1', '$2', '$3')} LIMIT 1`,
      [user.userId, user.email ?? null, user.phoneNumber ?? null],
    );
    if (filas.length > 0) {
      throw conCodigo(
        ConflictException,
        409,
        'No se puede restaurar: el correo o el teléfono de la cuenta ya lo usa otra cuenta activa',
        CODIGOS_DE_ERROR.USER_RESTORE_CONFLICT,
      );
    }
  }

  /**
   * El cliente da de baja su propia cuenta. Misma baja lógica que `remove`
   * (usuario, perfil y direcciones con `deletedAt`, Firebase deshabilitado,
   * auditoría por el subscriber), con una regla más: si tiene pedidos en curso,
   * en cualquier distribuidora, es 409. Es idempotente: repetirla sobre una
   * cuenta ya dada de baja responde igual, sin tocar nada más que reintentar
   * la deshabilitación en Firebase.
   */
  async removeOwnAccount(userId: string): Promise<MessageResponseDto> {
    const user = await this.userRepository.findOne({
      where: { userId },
      withDeleted: true,
      select: { userId: true, firebaseUid: true, deletedAt: true },
    });
    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }
    if (user.deletedAt) {
      if (user.firebaseUid) {
        await this.deshabilitarCuenta(userId, user.firebaseUid);
      }
      return MessageResponseDto.of('Tu cuenta ya estaba dada de baja');
    }
    await this.remove(userId, { rechazarConPedidosEnCurso: true });
    return MessageResponseDto.of('Tu cuenta fue dada de baja');
  }

  private async deshabilitarCuenta(
    userId: string,
    firebaseUid: string,
  ): Promise<void> {
    // Sin refresh tokens vigentes, aunque la deshabilitación falle la cuenta
    // no renueva su sesión.
    await this.firebaseAuth.revokeRefreshTokensSafe(firebaseUid, this.logger);
    for (let intento = 1; intento <= INTENTOS_DESHABILITAR_CUENTA; intento++) {
      try {
        await this.firebaseAuth.updateUser(firebaseUid, { disabled: true });
        return;
      } catch (error) {
        if (intento === INTENTOS_DESHABILITAR_CUENTA) {
          this.logger.error(
            `Usuario ${userId} dado de baja, pero su cuenta de Firebase ${firebaseUid} sigue HABILITADA tras ${intento} intentos: deshabilitarla a mano. Causa: ${errorMessage(error)}`,
          );
          return;
        }
        await new Promise((r) => setTimeout(r, ESPERA_ENTRE_INTENTOS_MS));
      }
    }
  }

  /**
   * Si el correo y el teléfono ya están en uso, cada uno por separado. Cuenta
   * también a los dados de baja: es la misma regla de `assertDisponible`, así
   * que "libre" acá nunca termina en un 409 en el alta. Antes
   * se buscaba un usuario con cualquiera de los dos y se marcaba el correo
   * como usado si ese usuario tenía correo, aunque la coincidencia fuera por
   * el teléfono.
   */
  async checkUserExists(
    email?: string,
    phoneNumber?: string,
  ): Promise<UsuarioExisteDto> {
    const [emailUsado, telefonoUsado] = await Promise.all([
      email
        ? this.userRepository.exists({
            where: { email: emailIgualA(email) },
            withDeleted: true,
          })
        : Promise.resolve(false),
      phoneNumber
        ? this.userRepository.exists({
            where: { phoneNumber },
            withDeleted: true,
          })
        : Promise.resolve(false),
    ]);
    return {
      exists: emailUsado || telefonoUsado,
      email: emailUsado,
      phoneNumber: telefonoUsado,
    };
  }

  /**
   * Delega en el traductor compartido. Antes esto contemplaba sólo los
   * duplicados y convertía todo lo demás en un 500 sin registrar la causa:
   * crear un usuario con un rol inexistente daba "Unexpected error, check
   * server logs" y en los logs no había nada.
   */
  private handleDBExceptions(error: unknown): never {
    return traducirErrorDeBase(error, this.logger, 'usuarios');
  }

  async verifyEmail(userId: string): Promise<User> {
    const user = await this.findOne(userId);

    user.emailVerified = true;
    const updatedUser = await this.userRepository.save(user);

    return updatedUser;
  }

  async verifyEmailByAddress(email: string): Promise<User> {
    const user = await this.findOneByEmail(email);
    return await this.verifyEmail(user.userId);
  }

  async findOneByFirebaseUid(firebaseUid: string): Promise<User> {
    const user = await this.userRepository.findOne({
      where: { firebaseUid },
      relations: [
        'role',
        'customer',
        'customer.declaredCylinderType',
        'delivery',
        'cars',
      ],
    });

    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }

    return user;
  }

  /**
   * Correos de los administradores generales en actividad (no bloqueados ni
   * dados de baja, con correo cargado): el equipo de la plataforma.
   */
  async emailsDeSuperAdmins(): Promise<string[]> {
    const usuarios = await this.userRepository
      .createQueryBuilder('u')
      .innerJoin('u.role', 'r')
      .where('r.type = :tipo', { tipo: RoleType.SUPER_ADMIN })
      .andWhere('u.blocked = false')
      .andWhere('u.email IS NOT NULL')
      .getMany();
    return [...new Set(usuarios.flatMap((u) => (u.email ? [u.email] : [])))];
  }

  /** `true` si es un administrador general en actividad (sin baja ni bloqueo). */
  async esSuperAdminActivo(userId: string): Promise<boolean> {
    return (
      (await this.userRepository
        .createQueryBuilder('u')
        .innerJoin('u.role', 'r')
        .where('u.userId = :userId', { userId })
        .andWhere('r.type = :tipo', { tipo: RoleType.SUPER_ADMIN })
        .andWhere('u.blocked = false')
        .getCount()) > 0
    );
  }

  /** Los administradores generales en actividad, ordenados por nombre. */
  async superAdminsActivos(): Promise<User[]> {
    return this.userRepository
      .createQueryBuilder('u')
      .innerJoin('u.role', 'r')
      .where('r.type = :tipo', { tipo: RoleType.SUPER_ADMIN })
      .andWhere('u.blocked = false')
      .orderBy('u.fullName', 'ASC')
      .addOrderBy('u.userId', 'ASC')
      .getMany();
  }

  /** El tipo de rol de cada usuario (los que no existen no aparecen). */
  async findRoleTypes(userIds: string[]): Promise<Map<string, string>> {
    if (userIds.length === 0) return new Map();
    const usuarios = await this.userRepository.find({
      where: { userId: In(userIds) },
      relations: { role: true },
      withDeleted: true,
    });
    return new Map(
      usuarios.flatMap((u) => (u.role ? [[u.userId, u.role.type]] : [])),
    );
  }

  /**
   * Bloquea la cuenta dentro de la transacción de quien llama (el egreso de un
   * empleado). A diferencia de `toggleBlockUser`, no tiene vida propia: si la
   * transacción se revierte, el bloqueo también.
   */
  async bloquearEnTransaccion(
    manager: EntityManager,
    userId: string,
  ): Promise<void> {
    // La misma regla que el bloqueo por `/users`: no se deja a la empresa sin
    // administrador activo ni sin quien gestione los roles (409).
    const objetivo = await manager.findOne(User, {
      where: { userId },
      relations: ['role', 'admins'],
    });
    if (objetivo) await this.asegurarQueQuedaAdministrador(manager, objetivo);
    const { affected } = await manager.update(
      User,
      { userId },
      { blocked: true },
    );
    if (!affected) {
      throw new NotFoundException('Usuario no encontrado');
    }
    await cerrarSesionesDeLaCuenta(
      manager,
      userId,
      MotivoDeCierreDeSesion.BLOCKED,
    );
  }

  /**
   * Revoca las sesiones de Firebase de un usuario por su id (el egreso de un
   * empleado lo bloquea dentro de su propia transacción y no conoce el uid).
   * Sin cuenta de acceso no hace nada; si Firebase falla se registra.
   */
  async revocarSesionesDe(userId: string): Promise<void> {
    const user = await this.userRepository.findOne({
      where: { userId },
      select: { userId: true, firebaseUid: true },
    });
    if (user?.firebaseUid) {
      await this.firebaseAuth.revokeRefreshTokensSafe(
        user.firebaseUid,
        this.logger,
      );
    }
  }

  /**
   * Corta en el momento las conexiones de tiempo real del usuario. Se llama
   * con el bloqueo o la baja ya confirmados: si la transacción se revirtiera,
   * el usuario quedaría desconectado sin motivo.
   */
  avisarAccesoRevocado(userId: string, motivo: MotivoAccesoRevocado): void {
    this.eventos.emit(
      EVENTO_ACCESO_REVOCADO,
      new AccesoRevocadoEvent(userId, motivo),
    );
  }

  /**
   * Bloquear o desbloquear. Bloquear a un administrador pasa por la misma
   * regla que su baja: no se bloquea al último administrador activo de la
   * distribuidora ni al último super administrador (409).
   */
  async toggleBlockUser(
    id: string,
    shouldBlock: boolean,
    autorizar?: AutorizarEnTransaccion,
  ): Promise<BloqueoDeUsuarioDto> {
    const user = await this.userRepository.findOne({
      where: { userId: id },
      relations: ['role', 'admins'],
    });
    if (!user) throw new NotFoundException('Usuario no encontrado');

    await this.dataSource.transaction(async (manager) => {
      if (autorizar) await autorizar(manager);
      if (shouldBlock) await this.asegurarQueQuedaAdministrador(manager, user);
      // `save` y no `update`: sólo así el cambio queda en la auditoría de datos.
      const actual = await manager.findOneByOrFail(User, {
        userId: user.userId,
      });
      actual.blocked = shouldBlock;
      await manager.save(actual);
      if (shouldBlock) {
        await cerrarSesionesDeLaCuenta(
          manager,
          user.userId,
          MotivoDeCierreDeSesion.BLOCKED,
        );
      }
    });
    user.blocked = shouldBlock;
    if (shouldBlock) {
      this.avisarAccesoRevocado(user.userId, 'bloqueo');
      if (user.firebaseUid) {
        await this.firebaseAuth.revokeRefreshTokensSafe(
          user.firebaseUid,
          this.logger,
        );
      }
    }

    return {
      id: user.userId,
      email: user.email ?? null,
      isBlocked: user.blocked,
      message: user.blocked ? 'Usuario bloqueado' : 'Usuario desbloqueado',
    };
  }
}
