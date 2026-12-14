import { Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { pedirAvisoAlAdmin } from '../../../common/events/aviso-al-admin';
import { ETIQUETA_DE_INTEGRACION, type Integracion } from '../integraciones';

/** Aviso a los administradores de la plataforma: la integración lleva `seguidas` controles fallando. */
export function avisarCaida(
  events: EventEmitter2,
  logger: Logger,
  integracion: Integracion,
  desde: string,
  seguidas: number,
  error: string | null,
): void {
  const etiqueta = ETIQUETA_DE_INTEGRACION[integracion];
  pedirAvisoAlAdmin(events, logger, {
    distributorId: null,
    kind: 'integration_down',
    title: `Servicio externo caído: ${etiqueta}`,
    body: `${etiqueta} falló ${seguidas} controles seguidos.${error ? ` Último error: ${error}` : ''}`,
    link: { entity: 'integration', id: integracion },
    dedupeKey: `integration-down:${integracion}:${desde}`,
  });
}

/** Aviso de que la integración volvió a responder; `desde` es la marca de la caída que se cierra. */
export function avisarRecuperacion(
  events: EventEmitter2,
  logger: Logger,
  integracion: Integracion,
  desde: string,
): void {
  const etiqueta = ETIQUETA_DE_INTEGRACION[integracion];
  pedirAvisoAlAdmin(events, logger, {
    distributorId: null,
    kind: 'integration_recovered',
    title: `Servicio externo recuperado: ${etiqueta}`,
    body: `${etiqueta} volvió a responder.`,
    link: { entity: 'integration', id: integracion },
    dedupeKey: `integration-recovered:${integracion}:${desde}`,
  });
}
