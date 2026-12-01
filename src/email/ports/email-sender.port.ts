/**
 * PUERTO de envío de emails. Los llamadores (`EmailService`, los avisos al
 * administrador, los crones) hablan con ESTA interfaz: «mandá este HTML a esta
 * dirección». La implementación (`EmailOutboxAdapter`) lo deja en la cola de
 * correos y un trabajador lo entrega con reintentos; el envío real es del
 * transporte (`EmailTransportPort`).
 *
 * Se declara como clase abstracta porque en NestJS es el token de inyección
 * idiomático para puertos (las interfaces no existen en runtime).
 */
import type { EntityManager } from 'typeorm';
import { AvisoContexto } from '../../notification-log/domain/aviso';

/** Un correo con credencial: la plantilla y sus datos; el enlace se genera al enviar. */
export interface CredencialDeCorreo {
  template: string;
  /** Datos de la plantilla. Nunca el enlace ni un token. */
  params: Record<string, unknown>;
}

export interface SendEmailInput {
  to: string;
  subject: string;
  /** El correo ya armado. Con `credencial` se ignora (puede ir vacío): el HTML se arma al enviar. */
  html: string;
  /** Versión en texto plano (la arma `armarCorreo`); opcional para no romper a quien sólo manda HTML. */
  text?: string;
  /**
   * Para el registro de avisos enviados: de qué aviso se trata (tipo, pedido,
   * destinatario, distribuidora). Opcional; sin tipo queda `UNKNOWN`.
   */
  registro?: AvisoContexto;
  /**
   * Clave que evita encolar dos veces el mismo correo (p. ej.
   * `admin-notification:<id>:<userId>`). Sin ella se arma una a partir del tipo,
   * el destinatario, el contenido y el minuto.
   */
  dedupeKey?: string;
  /** La transacción del llamador: el correo queda encolado junto con el hecho que lo origina. */
  manager?: EntityManager;
  /** Cuánto sirve mandarlo desde ahora; por omisión, la vigencia del tipo. */
  vigenciaMs?: number;
  /** 0 cuenta, 1 operativo, 2 resumen; por omisión, la del tipo. */
  prioridad?: 0 | 1 | 2;
  /** El aviso de la bandeja del administrador que este correo acompaña. */
  adminNotificationId?: string;
  /** Marca el correo como credencial: no se guarda `html` y el enlace se arma al enviar. */
  credencial?: CredencialDeCorreo;
}

export abstract class EmailSenderPort {
  /**
   * Encola un email y resuelve cuando la fila quedó guardada: el envío real y
   * sus reintentos son del trabajador de la cola. Sólo rechaza si no se pudo
   * guardar (base caída o contenido inválido), no por un fallo del proveedor.
   */
  abstract send(input: SendEmailInput): Promise<void>;
}
