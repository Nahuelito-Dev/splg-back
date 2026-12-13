import { ConfigService } from '@nestjs/config';
import { app } from 'firebase-admin';
import { NotificationLogRecorder } from '../../notification-log/notification-log.recorder';
import { crearObservadaDePrueba } from '../../observability/integraciones/testing/observada-de-prueba';
import {
  clasificarErrorDeFcm,
  clasificarErrorDeFirebaseAuth,
} from './clasificar-firebase';
import { FcmAdapter } from './fcm.adapter';
import { FirebaseAuthAdapter } from './firebase-auth.adapter';

const conCodigo = (code: string): Error =>
  Object.assign(new Error(`falló ${code}`), { code });

describe('clasificarErrorDeFirebaseAuth', () => {
  it.each([
    'auth/id-token-expired',
    'auth/id-token-revoked',
    'auth/invalid-id-token',
    'auth/argument-error',
    'auth/user-not-found',
    'auth/email-already-exists',
  ])('%s es un token o un dato del usuario: no es falla', (code) => {
    expect(clasificarErrorDeFirebaseAuth(conCodigo(code))).toBe('business');
  });

  it.each([
    'app/invalid-credential',
    'auth/invalid-credential',
    'auth/insufficient-permission',
  ])('%s es la credencial del proyecto rechazada', (code) => {
    expect(clasificarErrorDeFirebaseAuth(conCodigo(code))).toBe('rejected');
  });

  it.each([
    'auth/internal-error',
    'auth/network-request-failed',
    'auth/algo-nuevo',
  ])('%s cuenta como falla del servicio', (code) => {
    expect(clasificarErrorDeFirebaseAuth(conCodigo(code))).toBe('error');
  });

  it('un plazo vencido es timeout, también con código de la app', () => {
    expect(
      clasificarErrorDeFirebaseAuth(conCodigo('app/network-timeout')),
    ).toBe('timeout');
    expect(clasificarErrorDeFirebaseAuth({ name: 'TimeoutError' })).toBe(
      'timeout',
    );
  });

  it('un error sin código es una falla', () => {
    expect(clasificarErrorDeFirebaseAuth(new Error('x'))).toBe('error');
    expect(clasificarErrorDeFirebaseAuth(null)).toBe('error');
  });
});

describe('clasificarErrorDeFcm', () => {
  it.each([
    'messaging/registration-token-not-registered',
    'messaging/invalid-registration-token',
    'messaging/invalid-argument',
  ])('%s es un token vencido o un mensaje mal armado: no es falla', (code) => {
    expect(clasificarErrorDeFcm(conCodigo(code))).toBe('business');
  });

  it.each([
    'messaging/mismatched-credential',
    'messaging/third-party-auth-error',
    'messaging/invalid-apns-credentials',
  ])('%s es una credencial rechazada', (code) => {
    expect(clasificarErrorDeFcm(conCodigo(code))).toBe('rejected');
  });

  it.each([
    'messaging/server-unavailable',
    'messaging/internal-error',
    'messaging/message-rate-exceeded',
  ])('%s es una falla del servicio', (code) => {
    expect(clasificarErrorDeFcm(conCodigo(code))).toBe('error');
  });

  it('un código de auth no se confunde con uno de messaging', () => {
    expect(clasificarErrorDeFcm(conCodigo('auth/user-not-found'))).toBe(
      'error',
    );
  });
});

describe('FirebaseAuthAdapter observado', () => {
  const armar = (auth: Record<string, jest.Mock>) => {
    const t = crearObservadaDePrueba();
    const adapter = new FirebaseAuthAdapter(
      { auth: () => auth } as unknown as app.App,
      t.obs,
    );
    return { t, adapter };
  };

  it('un token vencido cuenta como llamada correcta y no deja evento', async () => {
    const { t, adapter } = armar({
      verifyIdToken: jest
        .fn()
        .mockRejectedValue(conCodigo('auth/id-token-expired')),
    });
    await expect(adapter.verifyIdToken('x')).rejects.toMatchObject({
      code: 'auth/id-token-expired',
    });
    expect(await t.llamadas()).toEqual([
      expect.objectContaining({
        integration: 'firebase_auth',
        operation: 'verify_token',
        calls: 1,
        errors: 0,
        rejected: 0,
      }),
    ]);
    expect(t.eventos()).toHaveLength(0);
  });

  it('una falla interna cuenta como error y deja evento; devuelve el mismo error', async () => {
    const error = conCodigo('auth/internal-error');
    const { t, adapter } = armar({
      createUser: jest.fn().mockRejectedValue(error),
    });
    await expect(adapter.createUser({ email: 'a@b.com' })).rejects.toBe(error);
    expect(await t.llamadas()).toEqual([
      expect.objectContaining({ operation: 'user_create', errors: 1 }),
    ]);
    expect(t.eventos()[0]).toMatchObject({
      kind: 'call_failed',
      integration: 'firebase_auth',
    });
  });

  it('cada método de Firebase Auth cae en su operación', async () => {
    const auth = {
      verifyIdToken: jest.fn().mockResolvedValue({}),
      createUser: jest.fn().mockResolvedValue({}),
      getUserByEmail: jest.fn().mockResolvedValue({}),
      deleteUser: jest.fn().mockResolvedValue(undefined),
      updateUser: jest.fn().mockResolvedValue({}),
      revokeRefreshTokens: jest.fn().mockResolvedValue(undefined),
      generatePasswordResetLink: jest.fn().mockResolvedValue('l'),
      generateEmailVerificationLink: jest.fn().mockResolvedValue('l'),
    };
    const { t, adapter } = armar(auth);
    await adapter.verifyIdToken('t');
    await adapter.createUser({});
    await adapter.getUserByEmail('e');
    await adapter.deleteUser('u');
    await adapter.updateUser('u', {});
    await adapter.revokeRefreshTokens('u');
    await adapter.generatePasswordResetLink('e');
    await adapter.generateEmailVerificationLink('e');
    const por = Object.fromEntries(
      (await t.llamadas()).map((l) => [l.operation, l.calls]),
    );
    expect(por).toEqual({
      verify_token: 1,
      user_create: 1,
      user_get: 1,
      user_delete: 1,
      user_update: 1,
      revoke_tokens: 1,
      link_generate: 2,
    });
  });

  it('sin observadora funciona igual', async () => {
    const adapter = new FirebaseAuthAdapter({
      auth: () => ({
        verifyIdToken: jest.fn().mockResolvedValue({ uid: '1' }),
      }),
    } as unknown as app.App);
    await expect(adapter.verifyIdToken('t')).resolves.toEqual({ uid: '1' });
  });
});

describe('FcmAdapter observado', () => {
  const registro = {
    conRegistro: (_a: unknown, enviar: () => Promise<string>) => enviar(),
  } as unknown as NotificationLogRecorder;
  const A = '11111111-1111-4111-8111-111111111111';

  const armar = (send: jest.Mock) => {
    const t = crearObservadaDePrueba();
    const adapter = new FcmAdapter(
      { messaging: () => ({ send }) } as unknown as app.App,
      {
        get: (k: string) => (k === 'FCM_TIMEOUT_MS' ? '30' : undefined),
      } as unknown as ConfigService,
      registro,
      t.obs,
    );
    return { t, adapter };
  };

  it('un push que sale cuenta como llamada correcta de la empresa del aviso', async () => {
    const { t, adapter } = armar(jest.fn().mockResolvedValue('msg-1'));
    await adapter.sendToToken('tok', {}, { distributorId: A });
    expect(await t.llamadas()).toEqual([
      expect.objectContaining({
        integration: 'fcm',
        operation: 'send',
        distributorKey: A,
        calls: 1,
        timeouts: 0,
      }),
    ]);
  });

  it('un token vencido no es falla de FCM', async () => {
    const { t, adapter } = armar(
      jest
        .fn()
        .mockRejectedValue(
          conCodigo('messaging/registration-token-not-registered'),
        ),
    );
    await expect(adapter.sendToToken('tok', {})).rejects.toBeDefined();
    expect(await t.llamadas()).toEqual([
      expect.objectContaining({ calls: 1, errors: 0, rejected: 0 }),
    ]);
    expect(t.eventos()).toHaveLength(0);
  });

  it('una caída de FCM cuenta como error', async () => {
    const { t, adapter } = armar(
      jest.fn().mockRejectedValue(conCodigo('messaging/server-unavailable')),
    );
    await expect(adapter.sendToToken('tok', {})).rejects.toBeDefined();
    expect(await t.llamadas()).toEqual([
      expect.objectContaining({ calls: 1, errors: 1 }),
    ]);
  });

  it('si FCM no responde a tiempo y se sigue, cuenta como timeout con su evento', async () => {
    const { t, adapter } = armar(jest.fn(() => new Promise(() => undefined)));
    await expect(adapter.sendToToken('tok', {})).resolves.toBe('');
    expect(await t.llamadas()).toEqual([
      expect.objectContaining({ calls: 1, timeouts: 1, errors: 0 }),
    ]);
    expect(t.eventos()[0]).toMatchObject({
      kind: 'call_failed',
      outcome: 'timeout',
    });
  });
});
