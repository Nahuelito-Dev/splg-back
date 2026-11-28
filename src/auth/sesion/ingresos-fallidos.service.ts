import { Injectable, Logger } from '@nestjs/common';
import {
  SesionAuditService,
  type CanalDeIngreso,
} from '../../audit/data/sesion-audit.service';
import { errorMessage } from '../../common/errors/error-message';
import { normalizarEmail } from '../../common/utils/email.util';
import { RedisService } from '../../redis/redis.service';
import { RequestSource } from '../enum/request-source.enum';

/**
 * Tope del asiento de «Ingreso fallido».
 *
 *  - Por cuenta y motivo: uno cada 10 minutos. Quien mira la auditoría necesita
 *    saber que hubo intentos y de qué tipo, no cada reintento de la app (que
 *    repite el pedido en cada arranque mientras la cuenta siga bloqueada).
 *  - Por IP: 30 por hora entre todas las cuentas, para que un solo origen no
 *    llene la auditoría rotando cuentas. Encima está el cupo de 20 pedidos por
 *    minuto de la ruta, que corta antes de llegar acá.
 *
 * Pasado el tope el intento no se asienta (queda en el log del throttler). Si
 * Redis no responde tampoco se asienta: sin contador no hay tope, y la
 * auditoría no puede quedar a merced de quien la inunda.
 */
export const VENTANA_POR_CUENTA_MS = 10 * 60_000;
export const VENTANA_POR_IP_SEG = 60 * 60;
export const MAX_POR_IP_EN_LA_VENTANA = 30;

export interface IngresoRechazado {
  /** El correo del token ya verificado por Firebase. */
  email: string;
  /** El `code` del 401 (`ACCOUNT_BLOCKED`, `INVALID_CLIENT_SOURCE_ROLE`…). */
  code: string;
  /** `null` si el pedido no trajo un `X-Client-Source` válido (no se guarda el crudo). */
  origen: RequestSource | null;
  ip: string | null;
}

/**
 * Asienta como «Ingreso fallido» un `POST /v3/auth/session` rechazado con un
 * 401 de una cuenta identificada por su token. No guarda token ni contraseña:
 * sólo el correo, el canal, el origen, la IP y el `code` como motivo.
 */
@Injectable()
export class IngresosFallidosService {
  private readonly logger = new Logger(IngresosFallidosService.name);

  constructor(
    private readonly auditoria: SesionAuditService,
    private readonly redis: RedisService,
  ) {}

  /** Nunca rompe el rechazo: ante cualquier falla se registra en el log. */
  async registrar(rechazo: IngresoRechazado): Promise<void> {
    try {
      if (!(await this.hayLugar(rechazo))) return;
      await this.auditoria.registrarIngreso({
        ok: false,
        email: rechazo.email,
        canal: canalDe(rechazo.origen),
        origen: rechazo.origen,
        ip: rechazo.ip,
        motivo: rechazo.code,
      });
    } catch (error) {
      this.logger.error(
        `No se pudo asentar el ingreso fallido: ${errorMessage(error)}`,
      );
    }
  }

  private async hayLugar(rechazo: IngresoRechazado): Promise<boolean> {
    const cuenta = await this.redis.setIfAbsentMs(
      `ingreso-fallido:cuenta:${normalizarEmail(rechazo.email)}:${rechazo.code}`,
      VENTANA_POR_CUENTA_MS,
    );
    if (!cuenta) return false;
    if (!rechazo.ip) return true;
    const delOrigen = await this.redis.incrWithExpire(
      `ingreso-fallido:ip:${rechazo.ip}`,
      VENTANA_POR_IP_SEG,
    );
    return delOrigen <= MAX_POR_IP_EN_LA_VENTANA;
  }
}

function canalDe(origen: RequestSource | null): CanalDeIngreso {
  return origen === RequestSource.ADMIN_PANEL ? 'panel' : 'app';
}
