import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Resend } from 'resend';
import { IntegracionObservada } from '../../observability/integraciones/integracion-observada';
import { observarSiHay } from '../../observability/integraciones/observar';
import { MARCA_DE_LOS_MAILS } from '../marca';
import { TipoDeErrorDelCorreo } from '../outbox/domain/email-outbox';
import {
  EmailTransportPort,
  ErrorDeTransporte,
  MensajeDeCorreo,
} from '../ports/email-transport.port';
import {
  destinoDeRedireccion,
  redirigirCorreo,
} from '../redireccion-de-desarrollo';
import {
  clasificarErrorDeResend,
  clasificarErrorDeTransporte,
  ErrorDeResend,
} from './clasificar-error-de-resend';

/**
 * Remitente por omisión: el de prueba de Resend, que sólo entrega al correo
 * dueño de la cuenta. En producción se configura `EMAIL_FROM` con un dominio
 * verificado en Resend (p. ej. `OrixTech <noreply@dominio>`).
 */
export const REMITENTE_POR_OMISION = `${MARCA_DE_LOS_MAILS} <onboarding@resend.dev>`;

/** Lo que se espera a Resend antes de dar el envío por colgado. */
export const PLAZO_DE_ENVIO_MS = 10_000;

/**
 * Transporte del envío real sobre el SDK de Resend. Único lugar que conoce
 * `resend`. Entrega UN correo con plazo y clave de idempotencia, y clasifica lo
 * que falle (`ErrorDeTransporte`); reintentar, esperar y registrar es de la cola.
 *
 * Sin `RESEND_API_KEY` no hay cliente: `entregar` lanza `config/not_configured`
 * y la cola descarta el correo. Con `EMAIL_REDIRECT_TO` (y fuera de producción)
 * todo correo sale hacia esa dirección, marcado con su destinatario original;
 * la redirección no se guarda en la cola.
 */
@Injectable()
export class ResendEmailTransport extends EmailTransportPort {
  private readonly resend: Resend | null;
  private readonly remitente: string;
  private readonly redireccion: string | null;
  private readonly logger = new Logger(ResendEmailTransport.name);

  private readonly plazoMs = PLAZO_DE_ENVIO_MS;

  constructor(
    private readonly config: ConfigService,
    @Optional() private readonly observada?: IntegracionObservada,
  ) {
    super();
    const resendApiKey = this.config.get<string>('RESEND_API_KEY');
    this.resend = resendApiKey ? new Resend(resendApiKey) : null;
    this.remitente =
      this.config.get<string>('EMAIL_FROM')?.trim() || REMITENTE_POR_OMISION;
    this.redireccion = destinoDeRedireccion({
      NODE_ENV: this.config.get<string>('NODE_ENV'),
      EMAIL_REDIRECT_TO: this.config.get<string>('EMAIL_REDIRECT_TO'),
    });
    if (this.redireccion) {
      this.logger.warn(
        `EMAIL_REDIRECT_TO activo: todos los correos van a ${this.redireccion}`,
      );
    }
  }

  async entregar(
    mensaje: MensajeDeCorreo,
    opciones: { idempotencyKey: string },
  ): Promise<{ providerId: string | null }> {
    const cliente = this.resend;
    if (!cliente) {
      throw new ErrorDeTransporte(
        TipoDeErrorDelCorreo.CONFIG,
        'El envío de correo no está configurado (sin RESEND_API_KEY)',
        null,
        'not_configured',
      );
    }
    // Sin clave no se llama a nadie: no cuenta como llamada a la integración.
    return observarSiHay(
      this.observada,
      'resend',
      'send',
      null,
      () => this.enviar(cliente, mensaje, opciones),
      { clasificarError: clasificarErrorDeTransporte },
    );
  }

  /** ¿Hay clave del proveedor? Sin ella no hay nada que sondear. */
  estaConfigurado(): boolean {
    return this.resend !== null;
  }

  /**
   * Sondeo liviano (D-O6): listar los dominios, con plazo corto. No manda
   * ningún correo. Lanza si Resend no contesta bien.
   */
  async probe(plazoMs = 5000): Promise<void> {
    const cliente = this.resend;
    if (!cliente) throw new Error('Resend no está configurado');
    let temporizador: NodeJS.Timeout | undefined;
    const vencido = new Promise<never>((_, rechazar) => {
      temporizador = setTimeout(
        () =>
          rechazar(
            new ErrorDeTransporte(
              TipoDeErrorDelCorreo.TIMEOUT,
              `Resend no respondió en ${plazoMs / 1000} s`,
            ),
          ),
        plazoMs,
      );
    });
    try {
      const respuesta = await Promise.race([cliente.domains.list(), vencido]);
      if (respuesta.error) {
        throw clasificarErrorDeResend(respuesta.error as ErrorDeResend);
      }
    } finally {
      clearTimeout(temporizador);
    }
  }

  private async enviar(
    cliente: Resend,
    mensaje: MensajeDeCorreo,
    opciones: { idempotencyKey: string },
  ): Promise<{ providerId: string | null }> {
    const { to, subject, html, text } = this.redireccion
      ? redirigirCorreo(mensaje, this.redireccion)
      : mensaje;

    let temporizador: NodeJS.Timeout | undefined;
    const vencido = new Promise<never>((_, rechazar) => {
      temporizador = setTimeout(
        () =>
          rechazar(
            new ErrorDeTransporte(
              TipoDeErrorDelCorreo.TIMEOUT,
              `Resend no respondió en ${this.plazoMs / 1000} s`,
            ),
          ),
        this.plazoMs,
      );
    });
    try {
      const respuesta = await Promise.race([
        cliente.emails.send(
          {
            from: this.remitente,
            to,
            subject,
            html,
            ...(text !== undefined ? { text } : {}),
          },
          { idempotencyKey: opciones.idempotencyKey },
        ),
        vencido,
      ]);
      if (respuesta.error) {
        throw clasificarErrorDeResend(respuesta.error as ErrorDeResend);
      }
      return { providerId: respuesta.data?.id ?? null };
    } catch (error) {
      if (error instanceof ErrorDeTransporte) throw error;
      // El SDK no lanza por una respuesta de error; si lanza es la red.
      throw new ErrorDeTransporte(
        TipoDeErrorDelCorreo.PROVIDER_DOWN,
        error instanceof Error ? error.message : 'Falla de red con Resend',
      );
    } finally {
      clearTimeout(temporizador);
    }
  }
}
