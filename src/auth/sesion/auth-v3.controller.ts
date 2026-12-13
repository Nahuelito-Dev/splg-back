import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  InternalServerErrorException,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { Alcance } from '../../common/decorators/alcance.decorator';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { AuditaIngresoFallido } from '../../common/decorators/audita-ingreso-fallido.decorator';
import { SoloIdentidadFirebase } from '../../common/decorators/solo-identidad-firebase.decorator';
import { CODIGOS_DE_ERROR, conCodigo } from '../../common/errors/con-codigo';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { SinDistribuidora } from '../../common/decorators/sin-distribuidora.decorator';
import { normalizarEmail } from '../../common/utils/email.util';
import { UserResponseDto } from '../../users/dto/user-response.dto';
import { UserPhotoService } from '../../users/user-photo.service';
import { UserMapper } from '../../users/user.mapper';
import { UsersService } from '../../users/users.service';
import { PROVEEDOR_GOOGLE } from '../auth.service';
import { RequestSource, requestSourceDe } from '../enum/request-source.enum';
import { ipDe, MENSAJE_USUARIO_INEXISTENTE } from '../guards/jwt-auth.guard';
import { AbrirSesionDto, CerrarSesionDto } from './dto/sesion-request.dto';
import {
  EstadoDeLaSesion,
  SesionAbiertaDto,
  SesionCerradaDto,
  SesionDelDispositivoDto,
} from './dto/sesion-response.dto';
import { IngresosFallidosService } from './ingresos-fallidos.service';
import { OrigenDeLaSesion, SesionesService } from './sesiones.service';
import { SinControlDeSesion } from './sin-control-de-sesion.decorator';

/** Los 401 del `AuthGuard`, con el `code` que el cliente mapea a un mensaje. */
const RECHAZOS_DEL_GUARD =
  'Sin `X-Client-Source` (`MISSING_CLIENT_SOURCE`), sin token (`MISSING_TOKEN`), token vencido o inválido ' +
  '(`code` de Firebase y `authCode` `TOKEN_EXPIRED` o `TOKEN_INVALID`), el token no es de un usuario activo ' +
  '(`USER_NOT_FOUND`), la cuenta no tiene rol (`USER_WITHOUT_ROLE`), el rol no es de esta aplicación ' +
  '(`INVALID_CLIENT_SOURCE_ROLE`: por ejemplo un cliente en el panel), la cuenta está bloqueada ' +
  '(`ACCOUNT_BLOCKED`) o el personal no tiene distribuidora (`ADMIN_WITHOUT_DISTRIBUTOR`, `DRIVER_WITHOUT_DISTRIBUTOR`)';

/** Los 401 de la sesión única, en toda ruta autenticada que mira `X-Session-Id`. */
const RECHAZOS_DE_LA_SESION =
  'Sesión única: falta `X-Session-Id` y la aplicación lo exige (`SESSION_REQUIRED`), la sesión la reemplazó un ' +
  'ingreso en otro navegador o dispositivo (`SESSION_REPLACED`), se cerró por otro motivo (`SESSION_CLOSED`) o no ' +
  'existe, no es de esta cuenta o no es de esta aplicación (`SESSION_INVALID`)';

/** El encabezado de la sesión única, tal como lo documenta cada ruta que lo mira. */
const ENCABEZADO_X_SESSION_ID = {
  name: 'X-Session-Id',
  required: false,
  description:
    'El `sessionId` de `POST /v3/auth/session`. Si viene, se valida; el panel lo tiene que mandar siempre cuando ' +
    '`SESION_UNICA_PANEL` está prendida, y las apps cuando lo está `SESION_UNICA_APPS`.',
};

const CUPO = { default: { limit: 20, ttl: 60_000 } };

/**
 * La sesión del usuario (API v3). Son de la cuenta y no de una empresa: no
 * miran `X-Distributor` ni `X-Support-Session` (`@SinDistribuidora()`, alcance
 * de plataforma), así que una sesión de soporte terminada o una distribuidora
 * que ya no existe no impiden entrar, consultar la cuenta ni salir. Entran los
 * cuatro roles, cada uno desde su aplicación: no hay 403 por rol (el rol
 * equivocado para la aplicación es el 401 `INVALID_CLIENT_SOURCE_ROLE`).
 */
@ApiTags('Auth')
@ApiBearerAuth()
@SinDistribuidora()
@Alcance('plataforma')
@Controller({ path: 'auth', version: '3' })
export class AuthV3Controller {
  constructor(
    private readonly sesiones: SesionesService,
    private readonly users: UsersService,
    private readonly fotos: UserPhotoService,
    private readonly ingresosFallidos: IngresosFallidosService,
  ) {}

  @Get('me')
  @ApiOperation({
    summary: 'El usuario de la sesión',
    description:
      'El usuario del token, con su rol, su perfil (cliente o chofer) y sus direcciones: lo mismo que devolvía ' +
      '`GET /users/email/:email` para la cuenta propia. El usuario sale del token (por su `firebase_uid`), nunca ' +
      'de un parámetro: no hay forma de pedir el de otro.',
  })
  @ApiHeader(ENCABEZADO_X_SESSION_ID)
  @ApiOkResponse({ type: UserResponseDto })
  @ApiUnauthorizedResponse({
    description: `${RECHAZOS_DEL_GUARD}. ${RECHAZOS_DE_LA_SESION}`,
  })
  @ApiTooManyRequestsResponse({ description: 'Demasiados pedidos' })
  me(@CurrentUser() user: AuthenticatedUser): Promise<UserResponseDto> {
    return this.usuario(user.user_id);
  }

  @Post('session')
  @HttpCode(HttpStatus.OK)
  @SoloIdentidadFirebase()
  @AuditaIngresoFallido()
  @Throttle(CUPO)
  @ApiOperation({
    summary: 'Abrir la sesión después de ingresar con Firebase',
    description:
      'El paso de ingreso de las tres aplicaciones: se llama después del `signIn` de Firebase (y se puede llamar ' +
      'en cada arranque). Crea la sesión del dispositivo o reusa la que ya está abierta (una por `deviceId`; sin ' +
      '`deviceId`, una por usuario y aplicación), asienta el `Ingreso` en la auditoría (una vez por cada inicio de ' +
      'sesión de Firebase, no por cada llamada), sincroniza `email_verified` desde el token y devuelve el usuario. ' +
      'La sesión vence a los 30 días sin uso. Un rechazo con un token verificado (cuenta bloqueada, rol que no es de la ' +
      'aplicación, usuario inexistente…) queda asentado como «Ingreso fallido» en la auditoría (con tope: uno cada 10 ' +
      'minutos por cuenta y motivo). Si el token es de Google, la app es la de clientes y la cuenta todavía ' +
      'no existe, responde 200 con `status: ONBOARDING_REQUIRED` (sin usuario ni sesión, con los datos del token en ' +
      '`profile`): la app completa el alta con `POST /v3/auth/registro/google` y vuelve a llamar acá. ' +
      'Sesión única: abrir la sesión de un dispositivo cierra las otras sesiones abiertas de la cuenta (motivo ' +
      '`replaced`, una `Salida` por cada una en la auditoría, y sus sockets reciben `session:replaced`); el mismo ' +
      'dispositivo reusa la suya. Devuelve el `sessionId` que el cliente manda después en `X-Session-Id`. No mira ' +
      '`X-Session-Id`. Cupo: 20 por minuto.',
  })
  @ApiOkResponse({ type: SesionAbiertaDto })
  @ApiBadRequestResponse({
    description: '`deviceId` inválido o un campo que no existe',
  })
  @ApiUnauthorizedResponse({
    description:
      `${RECHAZOS_DEL_GUARD}. Con la sesión única exigida para la aplicación, abrir una sesión nueva (en ` +
      'cualquier dispositivo) pide un inicio de sesión de Firebase (`auth_time`) estrictamente posterior a la ' +
      'sesión reemplazada más nueva de la cuenta en esa aplicación (si no, `SESSION_REPLACED`) y al último «salir ' +
      'de todos» (si no, `SESSION_CLOSED`)',
  })
  @ApiTooManyRequestsResponse({ description: 'Demasiados pedidos' })
  @ApiServiceUnavailableResponse({
    description:
      '`SESSION_CACHE_UNAVAILABLE`: había otras sesiones que cerrar y la caché de sesiones no respondió; no se ' +
      'cerró ni se abrió nada. Se puede reintentar. `FIREBASE_LINK_UNAVAILABLE`: la cuenta se iba a vincular por su ' +
      'correo verificado y no se pudo confirmar que siga vigente (Redis no respondió); no se vinculó nada',
  })
  async session(
    @Body() dto: AbrirSesionDto,
    @Req() req: Request,
  ): Promise<SesionAbiertaDto> {
    const token = req.tokenDeAcceso;
    const user: AuthenticatedUser | undefined = req.user;
    if (!user) return this.sinCuenta(req);
    const { sesion } = await this.sesiones.abrir(
      {
        userId: user.user_id,
        email: user.email,
        // Sólo vale para el correo de la base: si la cuenta de Firebase cambió de
        // correo y la base todavía tiene el anterior, ese no quedó verificado.
        emailVerified:
          token?.emailVerified === true &&
          normalizarEmail(token.email ?? '') === normalizarEmail(user.email),
        authTime: token?.authTime,
      },
      origenDe(req, dto.deviceId),
    );
    return {
      status: EstadoDeLaSesion.AUTHENTICATED,
      user: await this.usuario(user.user_id),
      session: SesionDelDispositivoDto.desde(sesion),
    };
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @SinControlDeSesion()
  @Throttle(CUPO)
  @ApiOperation({
    summary: 'Cerrar la sesión',
    description:
      'Se llama antes del `signOut` de Firebase. Cierra la sesión del dispositivo, asienta la `Salida` en la ' +
      'auditoría y, si `notificationToken` es el token de push que la cuenta tiene guardado, lo desvincula. Con ' +
      '`revokeAll` cierra todas las sesiones de la cuenta y revoca sus refresh tokens (los otros dispositivos ' +
      'tienen que volver a ingresar cuando venza su token, como mucho en una hora). Es idempotente: repetirla ' +
      'responde 200 con `closedSessions: 0`. No mira `X-Session-Id`: se puede salir con una sesión ya ' +
      'reemplazada o cerrada. Con la sesión única exigida, después de `revokeAll` sólo abre sesión un inicio de ' +
      'sesión de Firebase posterior al corte. Cupo: 20 por minuto.',
  })
  @ApiOkResponse({ type: SesionCerradaDto })
  @ApiBadRequestResponse({
    description:
      '`deviceId`, `notificationToken` o `revokeAll` inválidos, o un campo que no existe',
  })
  @ApiUnauthorizedResponse({ description: RECHAZOS_DEL_GUARD })
  @ApiTooManyRequestsResponse({ description: 'Demasiados pedidos' })
  @ApiServiceUnavailableResponse({
    description:
      'Con `revokeAll`: las sesiones se cerraron pero el proveedor de acceso no respondió para revocar los tokens. ' +
      '`SESSION_CACHE_UNAVAILABLE`: la caché de sesiones no respondió y no se cerró nada. Las dos se pueden reintentar',
  })
  logout(
    @Body() dto: CerrarSesionDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ): Promise<SesionCerradaDto> {
    return this.sesiones.cerrar(
      { userId: user.user_id, email: user.email },
      origenDe(req, dto.deviceId),
      { revokeAll: dto.revokeAll, notificationToken: dto.notificationToken },
    );
  }

  /**
   * Un token verificado sin cuenta en la base. Sólo el ingreso con Google desde
   * la app de clientes se encamina al alta; cualquier otro caso es el 401 de
   * siempre.
   */
  private async sinCuenta(req: Request): Promise<SesionAbiertaDto> {
    const token = req.tokenDeAcceso;
    const origen = requestSourceDe(req.headers['x-client-source']);
    if (
      !token ||
      token.proveedor !== PROVEEDOR_GOOGLE ||
      origen !== RequestSource.CUSTOMER_APP
    ) {
      if (token && origen) {
        await this.ingresosFallidos.registrar({
          email: token.email,
          code: CODIGOS_DE_ERROR.USER_NOT_FOUND,
          origen,
          ip: ipDe(req),
        });
      }
      throw conCodigo(
        UnauthorizedException,
        401,
        MENSAJE_USUARIO_INEXISTENTE,
        CODIGOS_DE_ERROR.USER_NOT_FOUND,
      );
    }
    return {
      status: EstadoDeLaSesion.ONBOARDING_REQUIRED,
      user: null,
      session: null,
      profile: {
        email: token.email,
        fullName: token.nombre ?? null,
        photoUrl: token.foto ?? null,
      },
    };
  }

  private async usuario(userId: string): Promise<UserResponseDto> {
    const usuario = await this.users.findOne(userId);
    await this.fotos.firmar(usuario);
    return UserMapper.toDto(usuario);
  }
}

function origenDe(req: Request, deviceId?: string): OrigenDeLaSesion {
  const clientSource: RequestSource | null = requestSourceDe(
    req.headers['x-client-source'],
  );
  if (!clientSource) {
    // El guard ya rechazó la request sin un origen válido.
    throw new InternalServerErrorException(
      'La sesión llegó sin X-Client-Source',
    );
  }
  const ip = ipDe(req);
  const agente = req.headers['user-agent'];
  return {
    clientSource,
    deviceId,
    ip,
    userAgent: typeof agente === 'string' && agente ? agente : null,
  };
}
