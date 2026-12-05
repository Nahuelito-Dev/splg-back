import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { CODIGOS_DE_ERROR, conCodigo } from '../common/errors/con-codigo';
import type { RedisService } from '../redis/redis.service';

/**
 * Coordinación entre quien liga un uid de Firebase a una fila de `user` y quien
 * borra cuentas de Firebase sin dueño (la limpieza del alta guiada).
 *
 * - Los dos toman `pg_advisory_xact_lock(hashtext('firebase_uid:' || uid))`
 *   dentro de su transacción: el borrado verifica «no está ligada» y borra con
 *   el lock tomado, así nadie la liga en el medio.
 * - Antes de borrar, la limpieza deja la marca `firebase:uid-borrado:<uid>` en
 *   Redis. Quien liga, con el lock ya tomado, la consulta: si la cuenta se
 *   borró mientras esperaba, falla limpio (409 `FIREBASE_ACCOUNT_DELETED`) en
 *   vez de dejar un usuario con una cuenta que no existe.
 *
 * Un uid de Firebase no se reusa: la marca sólo tiene que durar más que un
 * token de la cuenta borrada (una hora) y que una transacción esperando el lock.
 */
export const VIGENCIA_DE_CUENTA_BORRADA_SEG = 7 * 24 * 60 * 60;

export function claveDeCuentaBorrada(uid: string): string {
  return `firebase:uid-borrado:${uid}`;
}

/**
 * El lock del uid, hasta el fin de la transacción de `manager`. Se espera 10 s
 * como mucho: quien lo tiene lo suelta en segundos (el borrado de Firebase
 * también tiene tope) y pasado eso la operación falla en vez de quedar esperando.
 */
export async function bloquearUid(
  manager: EntityManager,
  uid: string,
): Promise<void> {
  await manager.query("SET LOCAL lock_timeout = '10s'");
  await manager.query(
    `SELECT pg_advisory_xact_lock(hashtext('firebase_uid:' || $1))`,
    [uid],
  );
}

export function cuentaDeFirebaseBorrada(): ConflictException {
  return conCodigo(
    ConflictException,
    409,
    'La cuenta de acceso se dio de baja mientras se la vinculaba: no se guardó nada; volvé a intentarlo',
    CODIGOS_DE_ERROR.FIREBASE_ACCOUNT_DELETED,
  );
}

/**
 * Toma el lock del uid y confirma que la limpieza no borró la cuenta. Va dentro
 * de la transacción que escribe `user.firebase_uid`, antes de escribirlo.
 */
export async function asegurarUidVinculable(
  manager: EntityManager,
  redis: Pick<RedisService, 'get'>,
  uid: string,
): Promise<void> {
  await bloquearUid(manager, uid);
  let marca: string | null;
  try {
    marca = await redis.get(claveDeCuentaBorrada(uid));
  } catch {
    // Sin Redis no se puede saber si la cuenta se borró: tomarlo como «no
    // borrada» reabriría la carrera. Redis ya es requisito del sistema.
    throw conCodigo(
      ServiceUnavailableException,
      503,
      'No se pudo vincular la cuenta de acceso en este momento: volvé a intentarlo en unos minutos',
      CODIGOS_DE_ERROR.FIREBASE_LINK_UNAVAILABLE,
    );
  }
  if (marca !== null) throw cuentaDeFirebaseBorrada();
}
