import {
  Body,
  Controller,
  Get,
  InternalServerErrorException,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiOperation,
  ApiTags,
  ApiServiceUnavailableResponse,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { requestSourceDe } from '../auth/enum/request-source.enum';
import { Alcance } from '../common/decorators/alcance.decorator';
import { Public } from '../common/decorators/isPublic.decorator';
import { SinDistribuidora } from '../common/decorators/sin-distribuidora.decorator';
import { SoloIdentidadFirebase } from '../common/decorators/solo-identidad-firebase.decorator';
import { RoleType } from '../common/constants/role-type.enum';
import { UserResponseDto } from '../users/dto/user-response.dto';
import { UserMapper } from '../users/user.mapper';
import {
  RegistrarClienteGoogleDto,
  RegistrarClienteV3Dto,
  VersionesLegalesDto,
} from './dto/consentimiento.dto';
import { ConsentimientoService } from './consentimiento/consentimiento.service';
import {
  origenDelConsentimiento,
  pedidoDeConsentimiento,
} from './registro.controller';
import { RegistroService } from './registro.service';

/**
 * El alta pública de clientes de la API v3: lo mismo que `POST /auth/registro`
 * con el consentimiento a los términos y a la privacidad obligatorio.
 */
@Controller({ path: 'auth', version: '3' })
export class RegistroV3Controller {
  constructor(
    private readonly registro: RegistroService,
    private readonly consentimientos: ConsentimientoService,
  ) {}

  @Public()
  @Get('legal-versions')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiTags('Auth')
  @ApiOperation({
    summary: 'Versiones vigentes de los términos y de la privacidad',
    description:
      'Lo que tiene que aceptar un alta v3 (`termsVersion`, `privacyVersion`). Pública: la app la consulta antes de ' +
      'mostrar el formulario, así una versión nueva de los legales no la deja sin poder registrar.',
  })
  @ApiOkResponse({ type: VersionesLegalesDto })
  @ApiTooManyRequestsResponse({ description: 'Demasiadas consultas seguidas' })
  versionesLegales(): VersionesLegalesDto {
    const { termsVersion, privacyVersion } = this.consentimientos.vigentes();
    return { termsVersion, privacyVersion };
  }

  // Mismo cupo que `POST /auth/registro`: un alta crea una cuenta en Firebase
  // y manda un correo.
  @Public()
  @Post('registro')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiTags('Auth')
  @ApiOperation({
    summary: 'Registrarse como cliente aceptando términos y privacidad',
    description:
      'Igual que `POST /auth/registro` pero con el consentimiento obligatorio (Ley 25.326): `acceptedTerms` y ' +
      '`acceptedPrivacy` en `true`, con las versiones vigentes. El consentimiento queda asentado (versión, fecha, ' +
      'IP y agente) en la misma transacción del alta. Después del alta se envía el correo de verificación, que no ' +
      'bloquea el uso de la cuenta.',
  })
  @ApiCreatedResponse({ type: UserResponseDto })
  @ApiBadRequestResponse({
    description:
      'Datos inválidos; no aceptó los términos (`TERMS_NOT_ACCEPTED`) o la privacidad (`PRIVACY_NOT_ACCEPTED`)',
  })
  @ApiConflictResponse({
    description:
      'Email o teléfono ya en uso; la versión aceptada no es la vigente (`TERMS_VERSION_OUTDATED`, `PRIVACY_VERSION_OUTDATED`; el cuerpo trae `currentVersion`); la cuenta de acceso recién creada la borró la limpieza del alta guiada antes de guardarse (`FIREBASE_ACCOUNT_DELETED`, muy raro; no se guardó nada)',
  })
  @ApiTooManyRequestsResponse({ description: 'Demasiadas altas seguidas' })
  @ApiServiceUnavailableResponse({
    description:
      '`FIREBASE_LINK_UNAVAILABLE`: no se pudo confirmar que la cuenta de acceso siga vigente (Redis no respondió); no se guardó nada. Se puede reintentar',
  })
  async registrarCliente(
    @Body() dto: RegistrarClienteV3Dto,
    @Req() req: Request,
  ): Promise<UserResponseDto> {
    const user = await this.registro.registrar(
      { ...dto, rol: RoleType.CUSTOMER },
      { tipo: 'anonimo' },
      null,
      {
        pedido: pedidoDeConsentimiento(dto),
        exigido: true,
        ...origenDelConsentimiento(req),
      },
    );
    return UserMapper.toDto(user);
  }

  // Con el token de Google y sin cuenta en la base (`@SoloIdentidadFirebase`):
  // el cupo se cuenta por token, como el de cualquier ruta con sesión.
  @Post('registro/google')
  @SoloIdentidadFirebase()
  @SinDistribuidora()
  @Alcance('plataforma')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiTags('Auth')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Registrarse como cliente con una cuenta de Google',
    description:
      'Se llama con el ID token de Firebase del ingreso con Google (`Authorization: Bearer`, `X-Client-Source: ' +
      'customer-app`) cuando `POST /v3/auth/session` respondió `ONBOARDING_REQUIRED`. El `uid` y el correo salen ' +
      'del token, nunca del cuerpo (que no los admite); `email_verified` queda en `true` sólo si el token lo trae. ' +
      'No crea la cuenta en Firebase (ya existe) ni manda correo de verificación. El consentimiento es el de ' +
      '`POST /v3/auth/registro` y se asienta en la misma transacción. Después de la `201` la app llama a ' +
      '`POST /v3/auth/session`. Cupo: 10 por minuto.',
  })
  @ApiCreatedResponse({ type: UserResponseDto })
  @ApiBadRequestResponse({
    description:
      'Datos inválidos (teléfono, campos de más como `email` o `password`); sin nombre en el cuerpo ni en el token ' +
      '(`FULL_NAME_REQUIRED`); no aceptó los términos o la privacidad (`TERMS_NOT_ACCEPTED`, `PRIVACY_NOT_ACCEPTED`)',
  })
  @ApiUnauthorizedResponse({
    description:
      'Sin `X-Client-Source` (`MISSING_CLIENT_SOURCE`), sin token (`MISSING_TOKEN`), token vencido o inválido, ' +
      'la aplicación no es la de clientes o el rol de la cuenta no es de cliente (`INVALID_CLIENT_SOURCE_ROLE`), ' +
      'cuenta bloqueada (`ACCOUNT_BLOCKED`)',
  })
  @ApiForbiddenResponse({
    description: 'El token no es de Google (`GOOGLE_PROVIDER_REQUIRED`)',
  })
  @ApiConflictResponse({
    description:
      'La cuenta de Google ya está registrada (`ALREADY_REGISTERED`); el correo ya tiene una cuenta, con contraseña o ' +
      'dada de baja (`EMAIL_ALREADY_REGISTERED`); teléfono ya en uso; versión de los legales que no es la vigente ' +
      '(`TERMS_VERSION_OUTDATED`, `PRIVACY_VERSION_OUTDATED`); la cuenta de Google la borró la limpieza del alta ' +
      'guiada antes de guardarse (`FIREBASE_ACCOUNT_DELETED`, muy raro; no se guardó nada)',
  })
  @ApiTooManyRequestsResponse({ description: 'Demasiadas altas seguidas' })
  @ApiServiceUnavailableResponse({
    description:
      '`FIREBASE_LINK_UNAVAILABLE`: no se pudo confirmar que la cuenta de acceso siga vigente (Redis no respondió); no se guardó nada. Se puede reintentar',
  })
  async registrarConGoogle(
    @Body() dto: RegistrarClienteGoogleDto,
    @Req() req: Request,
  ): Promise<UserResponseDto> {
    const token = req.tokenDeAcceso;
    if (!token) {
      throw new InternalServerErrorException(
        'El registro con Google llegó sin el token verificado',
      );
    }
    const user = await this.registro.registrarConGoogle(
      token,
      req.user !== undefined,
      requestSourceDe(req.headers['x-client-source']),
      dto,
      {
        pedido: pedidoDeConsentimiento(dto),
        exigido: true,
        ...origenDelConsentimiento(req),
      },
    );
    return UserMapper.toDto(user);
  }
}
