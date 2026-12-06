import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBadGatewayResponse,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import { SoloLectura } from '../../audit/solo-lectura.decorator';
import { RoleType } from '../../common/constants/role-type.enum';
import { Auth } from '../../common/decorators/auth.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { SinDistribuidora } from '../../common/decorators/sin-distribuidora.decorator';
import { PermisoDePlataforma } from '../../common/permisos/catalogo-de-plataforma';
import { ThemeContrastErrorDto } from '../../distributor/dto/company-theme.dto';
import {
  CreateOnboardingDto,
  OnboardingHistoryQueryDto,
  OnboardingHistoryResponseDto,
  OnboardingOptionsDto,
  OnboardingResultDto,
  OnboardingValidationDto,
  ValidateOnboardingDto,
} from './dto/onboarding.dto';
import { OnboardingService } from './onboarding.service';

const VALIDACION_DEL_CUERPO =
  'Validación por campo: falta `company`, `firstAdmin` o `plan`; `company.name` de 2 a 120 caracteres; `company.slug` que no es minúsculas, números y guiones (2 a 60); `company.taxId` que no tiene 11 dígitos; correo con formato inválido; `firstAdmin.fullName` de 2 a 120 caracteres; `plan.trialDays` fuera de 1 a 365; `templates.*` que no es un UUID; `theme.primaryColor` o `theme.accentColor` que no es `#RRGGBB`; un campo que no corresponde';

/**
 * Alta guiada de empresas (API v3, sólo `super_admin`, alcance `plataforma`):
 * no se leen `X-Distributor` ni `X-Support-Session`. La empresa nueva no
 * existe hasta que el alta se confirma entera.
 */
@ApiTags('Platform')
@Auth(RoleType.SUPER_ADMIN)
@SinDistribuidora()
@Controller({ path: 'platform/onboarding', version: '3' })
export class OnboardingController {
  constructor(private readonly altas: OnboardingService) {}

  @Post()
  @PermisoDePlataforma('plataforma.alta.gestionar')
  @ApiOperation({
    summary: 'Dar de alta una empresa (alta guiada)',
    description:
      'Todo o nada, en una transacción: la empresa con su suscripción al plan (en prueba si el plan es `trial`), sus datos base (caja central, depósito, puestos y planes de flota), el primer administrador con su legajo, la copia de las plantillas elegidas (productos con stock 0, zonas sin recargo, parámetros de procesos), las excepciones de módulo y el tema. La cuenta del primer administrador se crea sin contraseña: recibe un correo con el enlace para crearla y entra por `/d/<slug>/ingresar`. Si algo falla no queda nada, tampoco la cuenta. Lo copiado de una plantilla es de la empresa: cambiarlo no toca la plantilla ni a otras empresas.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description:
      'UUID v4 del intento. Repetirlo con el mismo cuerpo devuelve el mismo 201 sin crear otra empresa; un alta que falló se puede reintentar con la misma clave y el mismo cuerpo; con otro cuerpo es 409 `IDEMPOTENCY_KEY_REUSED`',
  })
  @ApiCreatedResponse({ type: OnboardingResultDto })
  @ApiBadRequestResponse({
    description: `Falta el encabezado (\`IDEMPOTENCY_KEY_REQUIRED\`) o no es un UUID v4 (\`IDEMPOTENCY_KEY_INVALID\`). ${VALIDACION_DEL_CUERPO}. El plan no existe (\`PLAN_NOT_FOUND\`); días de prueba en un plan que no es de prueba (\`TRIAL_DAYS_NOT_ALLOWED\`); una plantilla que no existe, está inactiva, es de otro tipo o tiene contenido inválido (\`TEMPLATE_INVALID\`); un módulo que no existe o con un valor que no es booleano (\`MODULE_UNKNOWN\`); un color sin contraste suficiente (\`THEME_CONTRAST_INSUFFICIENT\`, con la medición y la sugerencia)`,
    type: ThemeContrastErrorDto,
  })
  @ApiConflictResponse({
    description:
      'Ya hay una empresa con ese slug, vigente o dada de baja (`DISTRIBUTOR_SLUG_TAKEN`); el correo del primer administrador ya tiene una cuenta (`EMAIL_ALREADY_REGISTERED`); el lead está descartado (`LEAD_NOT_CONVERTIBLE`) o ya es cliente (`LEAD_CUSTOMER_IS_FINAL`); la clave ya se usó con otro cuerpo, aunque esa alta haya fallado (`IDEMPOTENCY_KEY_REUSED`); hay otro intento en curso con la misma clave, o uno que quedó sin terminar y todavía no cerró la limpieza programada (`IDEMPOTENCY_IN_PROGRESS`); la limpieza programada borró la cuenta del primer administrador antes de que el alta terminara (`FIREBASE_ACCOUNT_DELETED`). En todos los casos no se creó nada',
  })
  @ApiServiceUnavailableResponse({
    description:
      '`FIREBASE_LINK_UNAVAILABLE`: no se pudo confirmar que la cuenta del primer administrador siga vigente (Redis no respondió); no se creó nada y se puede reintentar con la misma clave',
  })
  @ApiBadGatewayResponse({
    description:
      'El servicio de cuentas (Firebase) no respondió, o no se pudo borrar la cuenta que dejó un intento fallido con la misma clave: no se creó nada y se puede reintentar con la misma clave (`FIREBASE_UNAVAILABLE`)',
  })
  crear(
    @Body() dto: CreateOnboardingDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentUser('user_id') actorUserId: string,
  ): Promise<OnboardingResultDto> {
    return this.altas.crear(dto, idempotencyKey, actorUserId);
  }

  @Post('validate')
  @HttpCode(HttpStatus.OK)
  @SoloLectura()
  @PermisoDePlataforma('plataforma.alta.gestionar')
  @ApiOperation({
    summary: 'Validar un alta sin crear nada',
    description:
      'El mismo cuerpo del alta, con todas las secciones opcionales: valida lo que venga y devuelve los conflictos por campo (slug o correo tomados, plan, plantillas, módulos, contraste del tema). Si trae `leadId`, comprueba que exista y se pueda convertir. El asistente lo llama al pasar de paso. No crea ni reserva nada: el alta vuelve a controlar todo.',
  })
  @ApiOkResponse({ type: OnboardingValidationDto })
  @ApiBadRequestResponse({ description: VALIDACION_DEL_CUERPO })
  validar(
    @Body() dto: ValidateOnboardingDto,
  ): Promise<OnboardingValidationDto> {
    return this.altas.validar(dto);
  }

  @Get('options')
  @PermisoDePlataforma('plataforma.alta.gestionar')
  @ApiOperation({
    summary: 'Opciones del alta guiada',
    description:
      'Lo que el asistente ofrece para elegir: los planes vigentes (con sus días de prueba, topes y módulos) y el catálogo de módulos con su nombre. Las plantillas se listan con `GET /v3/platform/templates`.',
  })
  @ApiOkResponse({ type: OnboardingOptionsDto })
  opciones(): Promise<OnboardingOptionsDto> {
    return this.altas.opciones();
  }

  @Get()
  @PermisoDePlataforma('plataforma.empresas.ver')
  @ApiOperation({
    summary: 'Historial de altas guiadas',
    description:
      'De la más nueva a la más vieja, completas y fallidas: empresa, plan, correo del primer administrador, plantillas copiadas (con su versión), quién la hizo y, si falló, por qué.',
  })
  @ApiOkResponse({ type: OnboardingHistoryResponseDto })
  @ApiBadRequestResponse({
    description: '`limit` fuera de 1 a 100 u `offset` negativo o no entero',
  })
  historial(
    @Query() query: OnboardingHistoryQueryDto,
  ): Promise<OnboardingHistoryResponseDto> {
    return this.altas.historial(query.limit, query.offset);
  }
}
