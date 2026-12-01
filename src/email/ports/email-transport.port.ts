import { TipoDeErrorDelCorreo } from '../outbox/domain/email-outbox';

/** Un correo ya armado, listo para entregar al proveedor. */
export interface MensajeDeCorreo {
  to: string;
  subject: string;
  html: string;
  text?: string;
}

/** Un envío que falló, ya clasificado: el trabajador decide con `kind` si reintenta. */
export class ErrorDeTransporte extends Error {
  constructor(
    readonly kind: TipoDeErrorDelCorreo,
    message: string,
    readonly httpStatus: number | null = null,
    /** `not_configured` cuando falta la clave del proveedor. */
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = 'ErrorDeTransporte';
  }
}

/**
 * PUERTO del envío real. Lo implementa el cliente del proveedor
 * (`ResendEmailTransport`); la cola (`EmailOutboxWorker`) habla con esta
 * interfaz y no conoce el SDK.
 */
export abstract class EmailTransportPort {
  /** Entrega el correo. Con la misma `idempotencyKey` el proveedor no lo manda dos veces. */
  abstract entregar(
    mensaje: MensajeDeCorreo,
    opciones: { idempotencyKey: string },
  ): Promise<{ providerId: string | null }>;
}
