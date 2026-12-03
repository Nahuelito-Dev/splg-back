import {
  Body,
  Controller,
  GoneException,
  HttpCode,
  HttpException,
  HttpStatus,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiGoneResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthService, MENSAJE_CREDENCIALES } from './auth.service';
import { LoginDto, SesionIniciadaDto, TokenValidoResponseDto } from './dto';
import { Public } from '../common/decorators/isPublic.decorator';
import {
  CanalDeIngreso,
  SesionAuditService,
} from '../audit/data/sesion-audit.service';
import { errorCode } from '../common/errors/error-message';
import { Alcance } from '../common/decorators/alcance.decorator';
import { conCodigo } from '../common/errors/con-codigo';

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly sesiones: SesionAuditService,
  ) {}

  @Post()
  @Alcance('ambos')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Validar el token de sesión',
    description:
      'Si la petición llega acá, el guard ya validó el token y la cuenta.',
  })
  @ApiCreatedResponse({ type: TokenValidoResponseDto })
  @ApiUnauthorizedResponse({ description: 'Token inválido o vencido' })
  checkToken(): TokenValidoResponseDto {
    return this.authService.checkIfTokenValid();
  }

  // El cupo estricto de acceso NO va por IP: lo lleva el throttler 'cuenta'
  // (8/min por cuenta, ver AppThrottlerGuard). Acá queda el cupo por IP del
  // throttler por defecto, que es el techo amplio contra un host que pruebe
  // muchas cuentas. Ponerle 8 por IP volvería a bloquear entre sí a los
  // usuarios que comparten IP pública.
  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Iniciar sesión desde las apps' })
  @ApiOkResponse({ type: SesionIniciadaDto })
  @ApiUnauthorizedResponse({
    description:
      'Email o contraseña incorrectos (misma respuesta para un usuario inexistente y para una contraseña equivocada) o cuenta dada de baja (Firebase la rechaza antes de mirar la clave: misma respuesta, no revela que existe). Con la clave correcta, una cuenta bloqueada recibe `La cuenta no está habilitada`',
  })
  @ApiBadRequestResponse({
    description: 'Falta el correo o la contraseña, o no son válidos',
  })
  @ApiTooManyRequestsResponse({ description: 'Demasiados intentos fallidos' })
  @ApiServiceUnavailableResponse({
    description:
      'El proveedor de acceso no responde: probar de nuevo en unos minutos',
  })
  login(
    @Body() dto: LoginDto,
    @Req() req: Request,
  ): Promise<SesionIniciadaDto> {
    return this.auditado(dto, req, 'app', () => this.authService.login(dto));
  }

  // El panel ingresa con el SDK de Firebase y abre su sesión en
  // `POST /v3/auth/session`, que deja asentado el ingreso: esta ruta no la
  // llama nadie.
  @Public()
  @Post('login/dashboard')
  @HttpCode(HttpStatus.GONE)
  @ApiOperation({
    summary: 'Iniciar sesión en el panel (retirada)',
    description:
      'Obsoleta: el panel ingresa con Firebase y abre su sesión en `POST /api/v3/auth/session`.',
    deprecated: true,
  })
  @ApiGoneResponse({
    description:
      'Ruta retirada. Usá POST /api/v3/auth/session (USE_V3_AUTH_SESSION).',
  })
  dashboardLogin(): never {
    throw conCodigo(
      GoneException,
      410,
      'Esta ruta fue retirada. Usá POST /api/v3/auth/session.',
      'USE_V3_AUTH_SESSION',
    );
  }

  /** Corre el ingreso y deja asentado en la auditoría si salió bien o falló. */
  private async auditado(
    dto: LoginDto,
    req: Request,
    canal: CanalDeIngreso,
    ingresar: () => Promise<SesionIniciadaDto>,
  ): Promise<SesionIniciadaDto> {
    const cabecera = req.headers['x-client-source'];
    const evento = {
      email: dto.email,
      canal,
      origen: typeof cabecera === 'string' ? cabecera : null,
      ip: typeof req.ip === 'string' ? req.ip : null,
    };
    try {
      const sesion = await ingresar();
      await this.sesiones.registrarIngreso({ ...evento, ok: true });
      return sesion;
    } catch (error) {
      await this.sesiones.registrarIngreso({
        ...evento,
        ok: false,
        motivo: motivoDelRechazo(error),
      });
      throw error;
    }
  }
}

/** Texto fijo del porqué: nunca el mensaje de Firebase ni datos de la cuenta. */
function motivoDelRechazo(error: unknown): string {
  if (error instanceof UnauthorizedException) {
    const mensaje = error.message;
    if (mensaje === MENSAJE_CREDENCIALES) return 'credenciales incorrectas';
    if (mensaje === 'Administrador no encontrado')
      return 'la cuenta no es de un administrador';
    return 'cuenta no habilitada';
  }
  if (error instanceof HttpException && error.getStatus() === 429) {
    return 'demasiados intentos';
  }
  return errorCode(error) ?? 'servicio no disponible';
}
