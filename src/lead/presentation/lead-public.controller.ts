import {
  Body,
  Controller,
  Headers,
  HttpStatus,
  Post,
  Req,
  Res,
  type RawBodyRequest,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiPayloadTooLargeResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Public } from '../../common/decorators/isPublic.decorator';
import { SinDistribuidora } from '../../common/decorators/sin-distribuidora.decorator';
import { LeadIntakeService } from '../application/lead-intake.service';
import { LeadIngestDto } from './dto/lead-input.dto';
import { LeadIngestResponseDto } from './dto/lead-response.dto';

/**
 * El alta pública de leads (LEADS.md §3), API v3. La llama la función de la
 * landing, no una persona: no hay sesión, la autenticación es la firma HMAC del
 * cuerpo crudo. Sin `LEADS_INGEST_SECRET` configurado responde 503: nunca
 * acepta un alta sin firma.
 */
@ApiTags('Leads (público)')
@SinDistribuidora()
@Controller({ path: 'public/leads', version: '3' })
export class LeadPublicController {
  constructor(private readonly alta: LeadIntakeService) {}

  @Public()
  @Post()
  @ApiOperation({
    summary: 'Alta de un lead desde el formulario de la landing',
    description:
      'Firmado: `X-Lead-Signature: sha256=<HMAC-SHA256 en hex de "<X-Lead-Timestamp>.<X-Lead-Client-Ip>.<cuerpo crudo>" con LEADS_INGEST_SECRET>` (la IP vacía si no se manda la cabecera) y `X-Lead-Timestamp` (segundos Unix, ±5 minutos; no se aceptan milisegundos). `Idempotency-Key` (UUID) obligatoria: repetirla con el mismo cuerpo devuelve lo mismo; con otro cuerpo, 409. Hace falta un correo o un teléfono. Si ya hay un lead abierto con el mismo correo o teléfono no crea otro: suma un evento al existente (200). Si el anterior ya es cliente o está descartado, crea uno nuevo (201). Se guarda el cuerpo completo, también los campos que esta documentación no lista. Cupo por IP del visitante (`X-Lead-Client-Ip`, opcional) y global; tope de 32 KB.',
  })
  @ApiHeader({
    name: 'X-Lead-Signature',
    required: true,
    example: 'sha256=3f5a…',
  })
  @ApiHeader({
    name: 'X-Lead-Timestamp',
    required: true,
    example: '1796500000',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    example: '5c0d9b8e-6a3e-4d6c-9a0e-2f7b6a1d9c11',
  })
  @ApiHeader({
    name: 'X-Lead-Client-Ip',
    required: false,
    description:
      'IP del visitante, para el cupo por IP. Va incluida en la firma: cambiarla invalida el pedido',
  })
  @ApiBody({ type: LeadIngestDto })
  @ApiCreatedResponse({
    type: LeadIngestResponseDto,
    description: 'Lead nuevo',
  })
  @ApiOkResponse({
    type: LeadIngestResponseDto,
    description:
      'Se sumó a un lead abierto, o repetición de un pedido ya resuelto',
  })
  @ApiBadRequestResponse({
    description:
      'Datos inválidos, falta el correo o el teléfono (`LEAD_CONTACT_REQUIRED`), falta la `Idempotency-Key` o no es un UUID (`IDEMPOTENCY_KEY_INVALID`)',
  })
  @ApiUnauthorizedResponse({
    description:
      'Firma ausente o inválida (`LEAD_SIGNATURE_INVALID`), o la hora de la firma fuera de los 5 minutos (`LEAD_SIGNATURE_EXPIRED`)',
  })
  @ApiConflictResponse({
    description:
      'La `Idempotency-Key` ya se usó con otro cuerpo (`IDEMPOTENCY_KEY_REUSED`)',
  })
  @ApiPayloadTooLargeResponse({
    description: 'El cuerpo pasa de 32 KB (`LEAD_PAYLOAD_TOO_LARGE`)',
  })
  @ApiTooManyRequestsResponse({
    description: 'Se pasó el cupo por IP o el global',
  })
  @ApiServiceUnavailableResponse({
    description:
      'La recepción no está configurada en este entorno (`LEADS_INGEST_NOT_CONFIGURED`)',
  })
  async crear(
    @Req() req: RawBodyRequest<Request>,
    @Body() cuerpo: Record<string, unknown>,
    @Headers('x-lead-signature') firma: string | undefined,
    @Headers('x-lead-timestamp') marcaDeTiempo: string | undefined,
    @Headers('x-lead-client-ip') ipDelVisitante: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LeadIngestResponseDto> {
    const resultado = await this.alta.ingestar({
      cuerpoCrudo: req.rawBody,
      cuerpo,
      firma,
      marcaDeTiempo,
      ipDelVisitante,
      idempotencyKey,
    });
    res.status(resultado.created ? HttpStatus.CREATED : HttpStatus.OK);
    return { leadId: resultado.leadId, created: resultado.created };
  }
}
