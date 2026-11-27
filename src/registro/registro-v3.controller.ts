import { Body, Controller, Get, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import {
  ApiBadRequestResponse,
  ApiOkResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../common/decorators/isPublic.decorator';
import { RoleType } from '../common/constants/role-type.enum';
import { UserResponseDto } from '../users/dto/user-response.dto';
import { UserMapper } from '../users/user.mapper';
import {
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
      'Email o teléfono ya en uso; la versión aceptada no es la vigente (`TERMS_VERSION_OUTDATED`, `PRIVACY_VERSION_OUTDATED`; el cuerpo trae `currentVersion`)',
  })
  @ApiTooManyRequestsResponse({ description: 'Demasiadas altas seguidas' })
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
}
