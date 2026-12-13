import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { AuditoriaDeDatos } from '../../audit/data/auditoria-de-datos';
import { AuditActionTypeId } from '../../audit/entities/audit-action-type.entity';
import { errorCode, errorMessage } from '../../common/errors/error-message';
import { FirebaseAuthPort } from '../../firebase/ports/firebase-auth.port';
import {
  bloquearUid,
  claveDeCuentaBorrada,
  VIGENCIA_DE_CUENTA_BORRADA_SEG,
} from '../../firebase/vinculo-de-uid';
import { registrarErrorAtrapado } from '../../process-run/process-run.context';
import { RedisService } from '../../redis/redis.service';
import { OnboardingRunStatus } from './entities/onboarding-run.entity';

/** El error que queda en un intento que nadie terminó. */
export const ALTA_ABANDONADA = 'ONBOARDING_ABANDONED';

/** El cerrojo de una clave de idempotencia: lo comparten el alta y la limpieza. */
export function cerrojoDelAlta(clave: string): string {
  return `onboarding:${clave}`;
}

/** Vigencia del cerrojo de una clave mientras se limpia su cuenta. */
const CERROJO_DE_LIMPIEZA_MS = 60_000;
/** Cuántas altas revisa una corrida. */
export const LOTE_DE_LIMPIEZA = 50;
/** Intentos de borrar una cuenta en una misma corrida; la siguiente corrida vuelve a probar. */
export const INTENTOS_DE_BORRADO = 3;
/** Tope de cada llamado a Firebase: el borrado corre con el lock del uid tomado. */
export const ESPERA_MAXIMA_DE_FIREBASE_MS = 5_000;

/** Lo que la limpieza necesita de un alta. */
export interface AltaALimpiar {
  onboarding_id: string;
  idempotency_key: string;
  status: OnboardingRunStatus;
  orphan_firebase_uid: string | null;
  /** El correo del primer administrador, para buscar la cuenta si no llegó a anotarse el uid. */
  email: string | null;
  created_at: Date | string;
}

/**
 * - `deleted`: la cuenta se borró (o ya no existía).
 * - `linked`: la cuenta es de un usuario de la base: no se toca, sólo se desanota.
 * - `kept`: no se pudo borrar; queda anotada para la próxima corrida.
 * - `none`: no había cuenta que limpiar (o el alta ya no estaba para limpiar).
 */
export type ResultadoDeUnaAlta = 'deleted' | 'linked' | 'kept' | 'none';

export interface ResultadoDeLimpieza {
  reviewed: number;
  deleted: number;
  linked: number;
  kept: number;
  /** Claves con un alta en curso en este momento: se dejan para después. */
  busy: number;
  failed: number;
}

/**
 * Limpieza de las cuentas de Firebase que dejó un alta guiada sin terminar:
 *
 * - Las `failed` con `orphan_firebase_uid` (la compensación no pudo borrar la
 *   cuenta).
 * - Las `pending` más viejas que el plazo: el proceso se cayó entre la cuenta y
 *   la transacción. Se marcan `failed` (`ONBOARDING_ABANDONED`) ANTES de borrar
 *   la cuenta, así una transacción rezagada ya no puede completarlas. Si el uid
 *   no llegó a anotarse, se busca la cuenta por el correo y sólo se toma si se
 *   creó después del intento.
 *
 * Nunca borra una cuenta ligada a un usuario de la base. Cada alta se limpia
 * con el cerrojo de su clave (el mismo del alta) y con escrituras
 * condicionadas por estado: repetir la limpieza no hace nada nuevo. El borrado
 * queda en la auditoría (un hecho que no es una columna) y el cambio de la fila,
 * por los triggers.
 */
@Injectable()
export class OnboardingCleanupService {
  private readonly logger = new Logger(OnboardingCleanupService.name);
  /** Espera entre intentos de borrado (crece con cada intento). */
  esperaEntreIntentosMs = 500;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly firebaseAuth: FirebaseAuthPort,
    private readonly redis: RedisService,
  ) {}

  /** Una corrida: las altas para limpiar, cada una con el cerrojo de su clave. */
  async barrer(minutosDeAbandono: number): Promise<ResultadoDeLimpieza> {
    const altas = await this.dataSource.query<AltaALimpiar[]>(
      `SELECT "onboarding_id", "idempotency_key", "status", "orphan_firebase_uid",
              "request" -> 'firstAdmin' ->> 'email' AS email, "created_at"
         FROM "onboarding_run"
        WHERE ("status" = 'failed' AND "orphan_firebase_uid" IS NOT NULL)
           OR ("status" = 'pending' AND "updated_at" < now() - make_interval(mins => $1::int))
        ORDER BY "created_at"
        LIMIT $2`,
      [minutosDeAbandono, LOTE_DE_LIMPIEZA],
    );
    const r: ResultadoDeLimpieza = {
      reviewed: altas.length,
      deleted: 0,
      linked: 0,
      kept: 0,
      busy: 0,
      failed: 0,
    };
    for (const alta of altas) {
      try {
        const bloqueo = await this.redis.withLock(
          cerrojoDelAlta(alta.idempotency_key),
          CERROJO_DE_LIMPIEZA_MS,
          () => this.limpiar(alta),
        );
        if (!bloqueo.obtenido) r.busy += 1;
        else if (bloqueo.valor !== 'none') r[bloqueo.valor] += 1;
      } catch (error) {
        r.failed += 1;
        registrarErrorAtrapado(error);
        this.logger.error(
          `Alta guiada ${alta.onboarding_id}: la limpieza falló: ${errorMessage(error)}`,
        );
      }
    }
    return r;
  }

  /**
   * Limpia la cuenta de un alta. Quien la llama tiene el cerrojo de la clave
   * (la limpieza programada o el reintento del alta).
   */
  async limpiar(alta: AltaALimpiar): Promise<ResultadoDeUnaAlta> {
    let uid = alta.orphan_firebase_uid;
    if (alta.status === OnboardingRunStatus.PENDING) {
      uid ??= await this.cuentaDelIntento(alta);
      // Primero se cierra el intento: una transacción rezagada ya no lo completa.
      const [cerradas] = await this.dataSource.query<
        [Array<{ orphan_firebase_uid: string | null }>, number]
      >(
        `UPDATE "onboarding_run"
            SET "status" = 'failed', "error" = $2,
                "orphan_firebase_uid" = COALESCE("orphan_firebase_uid", $3),
                "updated_at" = now()
          WHERE "onboarding_id" = $1 AND "status" = 'pending'
        RETURNING "orphan_firebase_uid"`,
        [alta.onboarding_id, ALTA_ABANDONADA, uid],
      );
      if (cerradas.length === 0) return 'none';
      uid = cerradas[0].orphan_firebase_uid;
      this.logger.warn(
        `Alta guiada ${alta.onboarding_id}: el intento quedó sin terminar; se cierra como abandonado`,
      );
    }
    if (!uid) return 'none';
    const cuenta = uid;

    // Verificar y borrar con el lock del uid tomado: quien liga un uid a un
    // usuario toma el mismo lock (`asegurarUidVinculable`), así que nadie la
    // liga entre la verificación y el borrado. La transacción dura lo que el
    // borrado (con sus reintentos): segundos.
    return this.dataSource.transaction(async (manager) => {
      await bloquearUid(manager, cuenta);
      if (await this.ligadaAUnUsuario(manager, cuenta)) {
        await this.desanotar(manager, alta.onboarding_id, cuenta, 'linked');
        this.logger.warn(
          `Alta guiada ${alta.onboarding_id}: la cuenta ${cuenta} es de un usuario de la base; no se borra`,
        );
        return 'linked';
      }
      // La marca va antes del borrado: quien esté esperando el lock para ligar
      // este uid la ve y falla limpio. Sin marca, no se borra.
      await this.redis.setex(
        claveDeCuentaBorrada(cuenta),
        VIGENCIA_DE_CUENTA_BORRADA_SEG,
        alta.onboarding_id,
      );
      if (!(await this.borrarConReintento(cuenta))) {
        await this.redis
          .del(claveDeCuentaBorrada(cuenta))
          .catch((error: unknown) =>
            this.logger.warn(
              `Alta guiada: no se pudo quitar la marca de la cuenta ${cuenta}: ${errorMessage(error)}`,
            ),
          );
        this.logger.error(
          `Alta guiada ${alta.onboarding_id}: no se pudo borrar la cuenta ${cuenta}; queda para la próxima corrida`,
        );
        return 'kept';
      }
      await this.desanotar(manager, alta.onboarding_id, cuenta, 'deleted');
      this.logger.log(
        `Alta guiada ${alta.onboarding_id}: cuenta ${cuenta} borrada`,
      );
      return 'deleted';
    });
  }

  /**
   * La cuenta que pudo crear un intento sin uid anotado: la del correo, sólo si
   * Firebase la creó después del intento (una anterior no es de esta alta).
   * Sin cuenta, `null`; si Firebase no contesta, lanza y el intento queda para
   * la próxima corrida.
   */
  private async cuentaDelIntento(alta: AltaALimpiar): Promise<string | null> {
    if (!alta.email) return null;
    try {
      const cuenta = await this.firebaseAuth.getUserByEmail(alta.email);
      const creada = new Date(cuenta.metadata.creationTime).getTime();
      if (!(creada >= new Date(alta.created_at).getTime())) {
        this.logger.warn(
          `Alta guiada ${alta.onboarding_id}: la cuenta del correo es anterior al intento; no se toca`,
        );
        return null;
      }
      return cuenta.uid;
    } catch (error) {
      if (errorCode(error) === 'auth/user-not-found') return null;
      throw error;
    }
  }

  private async ligadaAUnUsuario(
    manager: EntityManager,
    uid: string,
  ): Promise<boolean> {
    const filas = await manager.query<unknown[]>(
      'SELECT 1 FROM "user" WHERE "firebase_uid" = $1 LIMIT 1',
      [uid],
    );
    return filas.length > 0;
  }

  /** `true` si la cuenta ya no existe. */
  private async borrarConReintento(uid: string): Promise<boolean> {
    for (let intento = 1; intento <= INTENTOS_DE_BORRADO; intento++) {
      try {
        await conTope(
          this.firebaseAuth.deleteUser(uid),
          ESPERA_MAXIMA_DE_FIREBASE_MS,
        );
        return true;
      } catch (error) {
        if (errorCode(error) === 'auth/user-not-found') return true;
        this.logger.warn(
          `Alta guiada: intento ${intento} de borrar la cuenta ${uid}: ${errorMessage(error)}`,
        );
        if (intento < INTENTOS_DE_BORRADO) {
          await new Promise((listo) =>
            setTimeout(listo, this.esperaEntreIntentosMs * intento),
          );
        }
      }
    }
    return false;
  }

  /** Saca el uid del alta y deja asentado qué pasó con la cuenta. */
  private async desanotar(
    manager: EntityManager,
    onboardingId: string,
    uid: string,
    que: 'deleted' | 'linked',
  ): Promise<void> {
    await manager.query(
      `UPDATE "onboarding_run" SET "orphan_firebase_uid" = NULL, "updated_at" = now()
          WHERE "onboarding_id" = $1 AND "status" = 'failed' AND "orphan_firebase_uid" = $2`,
      [onboardingId, uid],
    );
    await AuditoriaDeDatos.registrar(manager, {
      actionTypeId:
        que === 'deleted'
          ? AuditActionTypeId.PHYSICAL_DELETE
          : AuditActionTypeId.UPDATE,
      entity: 'OnboardingRun',
      recordId: onboardingId,
      distributorId: null,
      details: [
        {
          field: 'firebase_account',
          oldValue: uid,
          newValue:
            que === 'deleted'
              ? '[cuenta de Firebase borrada por la limpieza del alta]'
              : '[cuenta ligada a un usuario: no se borra]',
        },
      ],
    });
  }
}

/** La promesa, o un error si no termina en `ms`. */
function conTope<T>(promesa: Promise<T>, ms: number): Promise<T> {
  let reloj: NodeJS.Timeout | undefined;
  const vencida = new Promise<never>((_, rechazar) => {
    reloj = setTimeout(
      () => rechazar(new Error(`Firebase no respondió en ${ms} ms`)),
      ms,
    );
  });
  return Promise.race([promesa, vencida]).finally(() => clearTimeout(reloj));
}
