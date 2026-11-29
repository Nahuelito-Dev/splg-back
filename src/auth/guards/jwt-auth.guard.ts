import {
  CanActivate,
  ExecutionContext,
  HttpException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  AuthService,
  MENSAJE_TOKEN_INVALIDO,
  type TokenDecodificado,
} from '../auth.service';
import { IdentidadDeSesionService } from '../identidad/identidad-de-sesion.service';
import { IngresosFallidosService } from '../sesion/ingresos-fallidos.service';
import { CODIGOS_DE_ERROR, conCodigo } from '../../common/errors/con-codigo';
import { UsersService } from '../../users/users.service';
import { clienteVetado } from '../../customer/veto/cliente-vetado.error';
import { VetoDeClientesService } from '../../customer/veto/veto-de-clientes.service';
import { RequestSource, requestSourceDe } from '../enum/request-source.enum';
import { User } from '../../users/entities/user.entity';
import { DistributorService } from '../../distributor/distributor.service';
import { RoleType } from '../../common/constants/role-type.enum';
import { ADMITE_CLIENTE_VETADO_KEY } from '../../common/decorators/admite-cliente-vetado.decorator';
import { AUDITA_INGRESO_FALLIDO_KEY } from '../../common/decorators/audita-ingreso-fallido.decorator';
import { SOLO_IDENTIDAD_FIREBASE_KEY } from '../../common/decorators/solo-identidad-firebase.decorator';
import { SIN_DISTRIBUIDORA_KEY } from '../../common/decorators/sin-distribuidora.decorator';
import { resolverAlcance } from '../../common/alcance/resolver-alcance';
import { SupportSessionResolver } from '../../support/application/support-session.resolver';
import type { Request } from 'express';
import { requestDelContexto } from '../../common/contexto/request-del-contexto';
import { ControlDeSesionService } from '../sesion/control-de-sesion.service';
import { ENCABEZADO_DE_SESION } from '../sesion/codigos-de-sesion';
import { SIN_CONTROL_DE_SESION_KEY } from '../sesion/sin-control-de-sesion.decorator';

/** Encabezado con el que el super admin hace una consulta de soporte. */
export const ENCABEZADO_DE_SOPORTE = 'x-support-session';

/** El 401 de un token válido que no corresponde a un usuario de esta app. */
export const MENSAJE_USUARIO_INEXISTENTE =
  'Usuario inexistente o sin un rol válido para esta aplicación';

/** Un uuid v4 canónico (para distinguir header X-Distributor id vs slug). */
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class AuthGuard implements CanActivate {
  public constructor(
    private readonly reflector: Reflector,
    private readonly authService: AuthService,
    private readonly usersService: UsersService,
    private readonly distributorService: DistributorService,
    private readonly sesionesDeSoporte: SupportSessionResolver,
    private readonly identidad: IdentidadDeSesionService,
    private readonly vetos: VetoDeClientesService,
    private readonly ingresosFallidos: IngresosFallidosService,
    private readonly controlDeSesion: ControlDeSesionService,
  ) {}

  public async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = requestDelContexto(context);

    const isPublic = this.reflector.get<boolean | undefined>(
      'isPublic',
      context.getHandler(),
    );

    if (isPublic) {
      const identificar = this.reflector.get<boolean | undefined>(
        'identificarSiHayToken',
        context.getHandler(),
      );
      if (identificar) {
        await this.identificarSiPuede(request, context);
      }
      return true;
    }

    const token = this.extractTokenFromHeader(request);
    const requestSource = this.extractRequestSourceFromHeader(request);

    if (!requestSource) {
      await this.asentarSinOrigen(request, token, context);
      throw noAutorizado(
        'Falta el encabezado X-Client-Source o no es válido',
        CODIGOS_DE_ERROR.MISSING_CLIENT_SOURCE,
      );
    }

    if (
      !token &&
      request.method === 'POST' &&
      request.url.includes('/auth/login')
    ) {
      const email = emailDelCuerpo(request.body);

      if (!email) {
        throw noAutorizado(
          'Falta el correo para iniciar sesión',
          CODIGOS_DE_ERROR.LOGIN_EMAIL_REQUIRED,
        );
      }

      const user = await this.usersService.findOneByEmail(email);
      this.validateUserRoleForApp(user, requestSource);

      return true;
    }

    if (!token) {
      throw noAutorizado(
        'Falta el token de acceso',
        CODIGOS_DE_ERROR.MISSING_TOKEN,
      );
    }

    await this.identificar(request, token, requestSource, context);

    return true;
  }

  /**
   * En la ruta de ingreso, un `X-Client-Source` faltante o inválido corta antes
   * de leer el token. Si el token es de alguien, el intento queda asentado como
   * «Ingreso fallido» (`MISSING_CLIENT_SOURCE`), sin el valor crudo del
   * encabezado y con el origen en blanco. Un token que no se verifica no se
   * asienta, y nada de esto cambia el 401.
   */
  private async asentarSinOrigen(
    request: Request,
    token: string | null,
    context: ExecutionContext,
  ): Promise<void> {
    if (
      !token ||
      this.reflector.get<boolean | undefined>(
        AUDITA_INGRESO_FALLIDO_KEY,
        context.getHandler(),
      ) !== true
    ) {
      return;
    }
    try {
      const { email } = await this.authService.decodeToken(token);
      if (!email) return;
      await this.ingresosFallidos.registrar({
        email,
        code: CODIGOS_DE_ERROR.MISSING_CLIENT_SOURCE,
        origen: null,
        ip: ipDe(request),
      });
    } catch {
      // Token que no verifica o falla de infraestructura: el 401 es el de siempre.
    }
  }

  /**
   * Para rutas `@PublicIdentificable()`: con token y `X-Client-Source`
   * válidos deja el usuario y la distribuidora en la request; en cualquier
   * otro caso la deja anónima (`distributorId = null`) sin rechazarla.
   */
  private async identificarSiPuede(
    request: Request,
    context: ExecutionContext,
  ): Promise<void> {
    request.distributorId = null;
    const token = this.extractTokenFromHeader(request);
    const requestSource = this.extractRequestSourceFromHeader(request);
    if (!token || !requestSource) return;
    try {
      await this.identificar(request, token, requestSource, context, false);
    } catch (error) {
      // Sólo un rechazo de autenticación (token vencido, usuario inexistente o
      // bloqueado) deja la request anónima. Una falla de infraestructura (la
      // base caída) se propaga: no se confunde con "no hay sesión".
      if (!(error instanceof HttpException)) throw error;
      request.user = undefined;
      request.distributorId = null;
      request.tokenDeAcceso = undefined;
    }
  }

  /**
   * Valida el token, carga el usuario y deja usuario y tenant en la request.
   * Con `controlarSesion` (todo menos las rutas públicas) valida además la
   * sesión única (`X-Session-Id`).
   */
  private async identificar(
    request: Request,
    token: string,
    requestSource: RequestSource,
    context: ExecutionContext,
    controlarSesion = true,
  ): Promise<void> {
    const token_user = await this.authService.decodeToken(token);

    if (!token_user.email) {
      throw noAutorizado(
        MENSAJE_TOKEN_INVALIDO,
        CODIGOS_DE_ERROR.TOKEN_INVALID,
      );
    }

    try {
      await this.identificarCuenta(
        request,
        token_user,
        requestSource,
        context,
        controlarSesion,
      );
    } catch (error) {
      // Un rechazo de la ruta de ingreso con un token verificado queda como
      // «Ingreso fallido»; el rechazo sale igual que siempre.
      if (
        error instanceof UnauthorizedException &&
        this.reflector.get<boolean | undefined>(
          AUDITA_INGRESO_FALLIDO_KEY,
          context.getHandler(),
        ) === true
      ) {
        const code = codigoDe(error);
        if (code) {
          await this.ingresosFallidos.registrar({
            email: token_user.email,
            code,
            origen: requestSource,
            ip: ipDe(request),
          });
        }
      }
      throw error;
    }
  }

  /**
   * La cuenta del token ya verificado: identidad, rol, bloqueo, sesión única y
   * tenant. La sesión va después del bloqueo y antes del tenant: es un 401 de
   * autenticación, así que gana sobre los 403 de empresa, veto o soporte (y
   * sobre `EstadoDeLaEmpresaGuard`, que corre después).
   */
  private async identificarCuenta(
    request: Request,
    token_user: TokenDecodificado,
    requestSource: RequestSource,
    context: ExecutionContext,
    controlarSesion: boolean,
  ): Promise<void> {
    // `@SoloIdentidadFirebase()`: sin cuenta en la base la request sigue con el
    // token verificado y sin usuario; con cuenta, todo igual que siempre.
    let resuelto: User | undefined;
    const soloIdentidad =
      this.reflector.get<boolean | undefined>(
        SOLO_IDENTIDAD_FIREBASE_KEY,
        context.getHandler(),
      ) === true;
    if (soloIdentidad) {
      const encontrado = await this.identidad.resolver(token_user, 'completo');
      if (!encontrado) {
        request.user = undefined;
        request.distributorId = null;
        request.tokenDeAcceso = token_user;
        return;
      }
      resuelto = encontrado;
    }

    const local_user = await this.getUser(token_user, requestSource, resuelto);

    // Las rutas que abren la sesión (`@SoloIdentidadFirebase()`) y las que la
    // cierran (`@SinControlDeSesion()`) no la miran: con una sesión reemplazada
    // se tiene que poder volver a entrar y salir.
    if (
      controlarSesion &&
      !soloIdentidad &&
      this.reflector.getAllAndOverride<boolean | undefined>(
        SIN_CONTROL_DE_SESION_KEY,
        [context.getHandler(), context.getClass()],
      ) !== true
    ) {
      await this.controlarSesion(request, local_user, requestSource);
    }

    // Rutas marcadas @SinDistribuidora() ignoran el HEADER, no el tenant:
    // el admin/chofer sigue acotado a la distribuidora de su perfil (y
    // sigue rechazado si no la tiene) igual que siempre. Sólo cambia para
    // customer/super_admin, que resuelven por header: ahí se trata como si
    // no hubiese header, así que uno residual o inexistente no rompe nada.
    // `getAllAndOverride` mira handler Y clase: si se marca el controller
    // entero, no queda ignorado en silencio a nivel método.
    const sinDistribuidora = this.reflector.getAllAndOverride<
      boolean | undefined
    >(SIN_DISTRIBUIDORA_KEY, [context.getHandler(), context.getClass()]);
    const distributor_id =
      local_user.role?.type === RoleType.SUPER_ADMIN
        ? await this.resolverSoporte(
            local_user,
            request,
            Boolean(sinDistribuidora),
            context,
          )
        : await this.resolveDistributor(
            local_user,
            request,
            sinDistribuidora,
            this.reflector.getAllAndOverride<boolean | undefined>(
              ADMITE_CLIENTE_VETADO_KEY,
              [context.getHandler(), context.getClass()],
            ) === true,
          );

    // getUser ya pasó por validateUserRoleForApp, que rechaza al usuario sin
    // rol o con un rol que no es de esta app: acá el rol es de RoleType.
    const actuaComoEmpresaPropia = request.ownedCompanyId !== undefined;
    // Dentro de una empresa propia el super admin no conserva privilegios de
    // plataforma: para TODA la autorización posterior es un admin de ese
    // tenant. El rol real queda separado, exclusivamente para la auditoría.
    const roleEfectivo = actuaComoEmpresaPropia
      ? RoleType.ADMIN
      : (local_user.role?.type as RoleType);
    request.user = {
      email: local_user.email ?? token_user.email,
      role: roleEfectivo,
      user_id: local_user.userId,
      distributor_id,
      support_session_id: request.supportSession?.id ?? null,
      actuaComoEmpresaPropia,
      actor_real_role: local_user.role?.type as RoleType,
    };
    // Tenant efectivo de la request (lo lee @CurrentDistributor()).
    request.distributorId = distributor_id;
    // Lo que la sesión necesita del token ya verificado (`auth/session`).
    request.tokenDeAcceso = token_user;
  }

  /**
   * El tenant del super admin (modo soporte):
   *  - con `X-Support-Session` válida, la empresa es la de la sesión y la
   *    request queda marcada (`request.supportSession`) para el `AlcanceGuard`
   *    y la base (sólo lectura). El `X-Distributor` no se mira.
   *  - sin sesión, el `X-Distributor` sólo vale si nombra una empresa propia
   *    de la plataforma (`ownedByPlatform`, vigente): la request queda marcada
   *    (`request.ownedCompanyId`) y el super admin opera esa empresa directo.
   *    El de cualquier otra empresa se ignora: tenant `null`, así que lo de una
   *    empresa sigue cerrado (403 `SUPPORT_SESSION_REQUIRED`).
   *
   * Las rutas de plataforma y las `@SinDistribuidora()` no miran ninguno de
   * los dos: el panel puede consultar su sesión, salir o verificar la cuenta
   * aunque mande el encabezado de una sesión que ya terminó.
   */
  private async resolverSoporte(
    user: User,
    request: Request,
    sinDistribuidora: boolean,
    context: ExecutionContext,
  ): Promise<string | null> {
    request.supportSession = undefined;
    request.ownedCompanyId = undefined;
    if (sinDistribuidora) return null;
    const alcance = resolverAlcance(this.reflector, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (alcance === null || alcance === 'plataforma') return null;
    const header = request.headers[ENCABEZADO_DE_SOPORTE];
    if (header === undefined) return this.empresaPropia(request);
    const id = Array.isArray(header) ? header[0] : header;
    const sesion = await this.sesionesDeSoporte.vigente(id ?? '', user.userId);
    request.supportSession = sesion;
    return sesion.distributorId;
  }

  /**
   * La empresa propia de la plataforma del `X-Distributor`, si lo es (si no,
   * `null`: el header no abre nada). Se consulta en cada request.
   */
  private async empresaPropia(request: Request): Promise<string | null> {
    const header = request.headers['x-distributor'];
    if (typeof header !== 'string' || !header) return null;
    const id = await this.distributorService.empresaPropiaVigente(header);
    if (id === null) return null;
    request.ownedCompanyId = id;
    return id;
  }

  /**
   * Resuelve el tenant (distribuidora) efectivo de la request:
   *  - admin/delivery: se DERIVA de su perfil (server-trusted). Se ignora
   *    cualquier header X-Distributor → un staff no puede operar otro tenant.
   *    Esto NO cambia con `ignorarHeader`: el staff nunca lee el header, así
   *    que no hay nada que "ignorar" de más.
   *  - customer: del header `X-Distributor` (slug o uuid), validado
   *    contra una distribuidora existente y no dada de baja (la suspendida
   *    la corta después `EstadoDeLaEmpresaGuard`). Sin header → null. Con
   *    `ignorarHeader` (ruta `@SinDistribuidora()`), se comporta como si el
   *    header no hubiese llegado: no lo lee, no lo valida, no puede romper.
   *    Si la empresa lo tiene vetado: 403 `CUSTOMER_VETOED_IN_DISTRIBUTOR`.
   * Devuelve null si el customer aún no eligió distribuidora. El super_admin
   * no pasa por acá: lo resuelve `resolverSoporte`.
   */
  private async resolveDistributor(
    user: User,
    request: Request,
    ignorarHeader = false,
    admiteVetado = false,
  ): Promise<string | null> {
    const role = user.role?.type;

    // Staff (admin/delivery) DEBE tener una distribuidora en su perfil. Si no la
    // tiene (dato inconsistente), NO se degrada a "ve todo" (eso sería fuga
    // cross-tenant): se rechaza. El super_admin es el único cross-tenant.
    if (role === RoleType.DELIVERY) {
      const id = user.delivery?.distributorId;
      if (!id) {
        throw noAutorizado(
          'El chofer no tiene una distribuidora asignada',
          CODIGOS_DE_ERROR.DRIVER_WITHOUT_DISTRIBUTOR,
        );
      }
      return id;
    }
    if (role === RoleType.ADMIN) {
      const id = user.admins?.[0]?.distributorId;
      if (!id) {
        throw noAutorizado(
          'El admin no tiene una distribuidora asignada',
          CODIGOS_DE_ERROR.ADMIN_WITHOUT_DISTRIBUTOR,
        );
      }
      return id;
    }

    // customer → header opcional, salvo que la ruta ya haya dicho que no lo
    // necesita: en ese caso ni se lee.
    if (ignorarHeader) {
      return null;
    }
    const header = request.headers['x-distributor'];
    if (!header || typeof header !== 'string') {
      return null;
    }
    let distributorId: string;
    try {
      // Por uuid o por slug, la misma regla: la empresa existe y no está dada
      // de baja (si no, 401 `INVALID_DISTRIBUTOR`). El estado no se mira acá:
      // la suspendida queda como tenant y la corta `EstadoDeLaEmpresaGuard`
      // con 403 `COMPANY_SUSPENDED` (salvo lo que una suspendida sigue usando).
      const distributor = UUID_RE.test(header)
        ? await this.distributorService.findOne(header)
        : await this.distributorService.findBySlug(header);
      distributorId = distributor.distributorId;
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
      throw noAutorizado(
        `Distribuidora '${header}' inválida o no disponible`,
        CODIGOS_DE_ERROR.INVALID_DISTRIBUTOR,
      );
    }
    // Único punto por el que un cliente entra a una empresa (`X-Distributor`):
    // el veto corta todas sus rutas con ella, y sólo con ella. Las rutas
    // `@SinDistribuidora()` y las públicas sin sesión no pasan por acá.
    if (
      !admiteVetado &&
      (await this.vetos.estaVetado(user.userId, distributorId))
    ) {
      throw clienteVetado();
    }
    return distributorId;
  }

  /**
   * Sesión única: la de `X-Session-Id` tiene que estar abierta y ser de esta
   * cuenta y de esta aplicación (`ControlDeSesionService`). Sin el encabezado
   * pasa, salvo que la aplicación lo exija (`SESSION_REQUIRED`).
   */
  private async controlarSesion(
    request: Request,
    user: User,
    requestSource: RequestSource,
  ): Promise<void> {
    await this.controlDeSesion.verificar(
      request.headers[ENCABEZADO_DE_SESION],
      user.userId,
      requestSource,
    );
  }

  private extractTokenFromHeader(request: Request): string | null {
    const [type, token] = request.headers.authorization?.split(' ') ?? [];
    return type === 'Bearer' && token ? token : null;
  }

  /**
   * El usuario del token, por su `firebase_uid` (con el respaldo por correo
   * verificado de `IdentidadDeSesionService`), ya validado para esta app.
   *
   * El texto del 401 es el mismo para «no existe» y para «el rol no es de esta
   * app»; lo que los distingue es el `code`. El token ya está verificado, así
   * que el código se lo dice al dueño de la cuenta y a nadie más.
   */
  private async getUser(
    token_user: TokenDecodificado,
    request_source: RequestSource,
    resuelto?: User,
  ): Promise<User> {
    let user: User | null;
    try {
      user =
        resuelto ?? (await this.identidad.resolver(token_user, 'completo'));
      if (user) this.validateUserRoleForApp(user, request_source);
    } catch (error) {
      // Una falla de infraestructura no es "usuario inexistente".
      if (!(error instanceof HttpException)) throw error;
      throw noAutorizado(
        MENSAJE_USUARIO_INEXISTENTE,
        codigoDe(error) ?? CODIGOS_DE_ERROR.USER_NOT_FOUND,
      );
    }
    if (!user) {
      throw noAutorizado(
        MENSAJE_USUARIO_INEXISTENTE,
        CODIGOS_DE_ERROR.USER_NOT_FOUND,
      );
    }

    // La cuenta bloqueada se rechaza acá y no dentro del try de arriba: si
    // fuera parte de ese bloque, el catch la confundiría con "usuario
    // inexistente" y el administrador que bloqueó no sabría si surtió efecto.
    //
    // Tiene que estar en el guard y no en el login, porque el panel y las dos
    // apps se autentican con el SDK de Firebase y nunca pasan por nuestro
    // endpoint de acceso: el guard es el único lugar por donde pasan todos.
    this.assertCuentaHabilitada(user);

    return user;
  }

  private assertCuentaHabilitada(user: User): void {
    if (user.blocked) {
      throw noAutorizado(
        'La cuenta está bloqueada. Comuníquese con la distribuidora.',
        CODIGOS_DE_ERROR.ACCOUNT_BLOCKED,
      );
    }
  }

  private validateUserRoleForApp(
    user: User,
    requestSource: RequestSource,
  ): void {
    const userRole = user.role?.type;

    if (!userRole) {
      throw noAutorizado(
        'Tu usuario no tiene un rol asignado',
        CODIGOS_DE_ERROR.USER_WITHOUT_ROLE,
      );
    }

    const validRolesForApp: Record<RequestSource, string[]> = {
      [RequestSource.ADMIN_PANEL]: ['admin', 'super_admin'],
      [RequestSource.CUSTOMER_APP]: ['customer'],
      [RequestSource.DELIVERY_APP]: ['delivery'],
    };

    if (!validRolesForApp[requestSource].includes(userRole)) {
      throw noAutorizado(
        'Tu rol no tiene acceso a esta aplicación',
        CODIGOS_DE_ERROR.INVALID_CLIENT_SOURCE_ROLE,
      );
    }
  }

  private extractRequestSourceFromHeader(
    request: Request,
  ): RequestSource | null {
    return requestSourceDe(request.headers['x-client-source']);
  }
}

/** Un 401 con su código fijo: mismo texto y status de siempre, más `code`. */
function noAutorizado(message: string, code: string): UnauthorizedException {
  return conCodigo(UnauthorizedException, 401, message, code);
}

/** El `code` de un rechazo propio (los de `noAutorizado`), si lo trae. */
function codigoDe(error: HttpException): string | undefined {
  const cuerpo = error.getResponse();
  if (typeof cuerpo === 'object' && 'code' in cuerpo) {
    return typeof cuerpo.code === 'string' ? cuerpo.code : undefined;
  }
  return undefined;
}

/** La IP de la conexión, si Express la conoce. */
export function ipDe(request: Request): string | null {
  const ip: unknown = request.ip;
  return typeof ip === 'string' && ip ? ip : null;
}

function emailDelCuerpo(cuerpo: unknown): string | null {
  if (typeof cuerpo === 'object' && cuerpo !== null && 'email' in cuerpo) {
    return typeof cuerpo.email === 'string' && cuerpo.email
      ? cuerpo.email
      : null;
  }
  return null;
}
