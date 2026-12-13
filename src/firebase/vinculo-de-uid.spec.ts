import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { asegurarUidVinculable, bloquearUid } from './vinculo-de-uid';

const TOPE = "SET LOCAL lock_timeout = '10s'";
const LOCK = `SELECT pg_advisory_xact_lock(hashtext('firebase_uid:' || $1))`;

describe('vínculo de un uid de Firebase', () => {
  const manager = { query: jest.fn().mockResolvedValue([]) };
  const redis = { get: jest.fn() };
  const tx = manager as unknown as EntityManager;

  beforeEach(() => {
    jest.clearAllMocks();
    redis.get.mockResolvedValue(null);
  });

  it('el lock del uid se pide con tope de espera: primero el SET LOCAL, después el advisory lock', async () => {
    await bloquearUid(tx, 'uid-1');
    expect(manager.query.mock.calls).toEqual([[TOPE], [LOCK, ['uid-1']]]);
  });

  it('sin marca de borrado, se puede vincular (con el lock ya tomado)', async () => {
    await expect(asegurarUidVinculable(tx, redis, 'uid-1')).resolves.toBe(
      undefined,
    );
    expect(redis.get).toHaveBeenCalledWith('firebase:uid-borrado:uid-1');
    expect(manager.query.mock.invocationCallOrder[1]).toBeLessThan(
      redis.get.mock.invocationCallOrder[0],
    );
  });

  it('con la marca: 409 FIREBASE_ACCOUNT_DELETED', async () => {
    redis.get.mockResolvedValue('alta-1');
    const error = await asegurarUidVinculable(tx, redis, 'uid-1').catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      code: 'FIREBASE_ACCOUNT_DELETED',
    });
  });

  it('Redis caído: 503 FIREBASE_LINK_UNAVAILABLE, nunca «no borrada»', async () => {
    redis.get.mockRejectedValue(new Error('ECONNREFUSED'));
    const error = await asegurarUidVinculable(tx, redis, 'uid-1').catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getStatus()).toBe(503);
    expect((error as ServiceUnavailableException).getResponse()).toMatchObject({
      code: 'FIREBASE_LINK_UNAVAILABLE',
    });
  });
});
