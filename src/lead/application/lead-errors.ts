import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { conCodigo } from '../../common/errors/con-codigo';
import { MotivoDeRechazo } from '../domain/lead-status.machine';

/** Los códigos de error de los leads (en inglés); el texto va en castellano. */
export const CODIGOS_DE_LEAD = {
  NOT_FOUND: 'LEAD_NOT_FOUND',
  CONTACT_REQUIRED: 'LEAD_CONTACT_REQUIRED',
  CLOSED_FOR_EDITING: 'LEAD_CLOSED_FOR_EDITING',
  IS_CUSTOMER: 'LEAD_IS_CUSTOMER',
  NOT_CONVERTIBLE: 'LEAD_NOT_CONVERTIBLE',
  ASSIGNEE_INVALID: 'LEAD_ASSIGNEE_INVALID',
  CUSTOMER_NOT_MANUAL: 'LEAD_CUSTOMER_NOT_MANUAL',
  CUSTOMER_IS_FINAL: 'LEAD_CUSTOMER_IS_FINAL',
  STATUS_UNCHANGED: 'LEAD_STATUS_UNCHANGED',
  STATUS_TRANSITION_INVALID: 'LEAD_STATUS_TRANSITION_INVALID',
  DISCARD_REASON_REQUIRED: 'LEAD_DISCARD_REASON_REQUIRED',
  DISCARD_NOTE_REQUIRED: 'LEAD_DISCARD_NOTE_REQUIRED',
  REOPEN_NOTE_REQUIRED: 'LEAD_REOPEN_NOTE_REQUIRED',
  BODY_INVALID: 'LEAD_BODY_INVALID',
  SIGNATURE_INVALID: 'LEAD_SIGNATURE_INVALID',
  SIGNATURE_EXPIRED: 'LEAD_SIGNATURE_EXPIRED',
  PAYLOAD_TOO_LARGE: 'LEAD_PAYLOAD_TOO_LARGE',
  INGEST_NOT_CONFIGURED: 'LEADS_INGEST_NOT_CONFIGURED',
} as const;

export function leadInexistente(): NotFoundException {
  return conCodigo(
    NotFoundException,
    404,
    'No existe ese lead o ya está dado de baja',
    CODIGOS_DE_LEAD.NOT_FOUND,
  );
}

export function faltaElContacto(): BadRequestException {
  return conCodigo(
    BadRequestException,
    400,
    'Falta un medio de contacto: cargá un correo o un teléfono',
    CODIGOS_DE_LEAD.CONTACT_REQUIRED,
  );
}

export function cerradoParaEditar(): ConflictException {
  return conCodigo(
    ConflictException,
    409,
    'El lead ya es cliente o está descartado: sólo admite notas',
    CODIGOS_DE_LEAD.CLOSED_FOR_EDITING,
  );
}

export function responsableInvalido(): BadRequestException {
  return conCodigo(
    BadRequestException,
    400,
    'El responsable tiene que ser un integrante activo del equipo de la plataforma',
    CODIGOS_DE_LEAD.ASSIGNEE_INVALID,
  );
}

/** La excepción HTTP de cada rechazo de la máquina de estados. */
export function excepcionDelRechazo(motivo: MotivoDeRechazo): Error {
  switch (motivo) {
    case MotivoDeRechazo.CLIENTE_NO_SE_PONE_A_MANO:
      return conCodigo(
        ConflictException,
        409,
        'El lead pasa a cliente solo, cuando se da de alta la empresa desde él',
        CODIGOS_DE_LEAD.CUSTOMER_NOT_MANUAL,
      );
    case MotivoDeRechazo.CLIENTE_ES_FINAL:
      return conCodigo(
        ConflictException,
        409,
        'El lead ya es cliente: su estado no se cambia',
        CODIGOS_DE_LEAD.CUSTOMER_IS_FINAL,
      );
    case MotivoDeRechazo.YA_ESTA_EN_ESE_ESTADO:
      return conCodigo(
        ConflictException,
        409,
        'El lead ya está en ese estado',
        CODIGOS_DE_LEAD.STATUS_UNCHANGED,
      );
    case MotivoDeRechazo.TRANSICION_INVALIDA:
      return conCodigo(
        ConflictException,
        409,
        'Ese cambio de estado no está permitido: un lead sólo avanza (o se descarta y se reabre en revisión)',
        CODIGOS_DE_LEAD.STATUS_TRANSITION_INVALID,
      );
    case MotivoDeRechazo.FALTA_MOTIVO_DE_DESCARTE:
      return conCodigo(
        UnprocessableEntityException,
        422,
        'Para descartar un lead hay que indicar el motivo',
        CODIGOS_DE_LEAD.DISCARD_REASON_REQUIRED,
      );
    case MotivoDeRechazo.FALTA_NOTA_DEL_DESCARTE:
      return conCodigo(
        UnprocessableEntityException,
        422,
        'Con el motivo «otro» hay que explicar por qué se descarta',
        CODIGOS_DE_LEAD.DISCARD_NOTE_REQUIRED,
      );
    case MotivoDeRechazo.FALTA_NOTA_AL_REABRIR:
      return conCodigo(
        UnprocessableEntityException,
        422,
        'Para reabrir un lead descartado hay que dejar una nota',
        CODIGOS_DE_LEAD.REOPEN_NOTE_REQUIRED,
      );
    case MotivoDeRechazo.NO_CONVERTIBLE:
      return conCodigo(
        ConflictException,
        409,
        'El lead está descartado y no se puede convertir en cliente',
        CODIGOS_DE_LEAD.NOT_CONVERTIBLE,
      );
  }
}
