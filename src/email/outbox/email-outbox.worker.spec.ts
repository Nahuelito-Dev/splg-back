import { ConfigService } from '@nestjs/config';
import { FindOperator, Repository } from 'typeorm';
import { NotificationStatus } from '../../notification-log/domain/aviso';
import { RedisService } from '../../redis/redis.service';
import { NotificationLogRecorder } from '../../notification-log/notification-log.recorder';
import { CODIGO_DE_PLANTILLA_INVALIDA, EmailService } from '../email.service';
import {
  EmailTransportPort,
  ErrorDeTransporte,
} from '../ports/email-transport.port';
import {
  EstadoDelCorreo,
  MotivoDeDescarte,
  TipoDeErrorDelCorreo as K,
} from './domain/email-outbox';
import { CLAVE_DEL_RITMO, EmailOutboxWorker } from './email-outbox.worker';
import { EmailOutbox } from './entities/email-outbox.entity';
import { CODIGO_YA_ACEPTADO } from '../infrastructure/clasificar-error-de-resend';
import { ESPERA_POR_LIMITE_MS, JITTER } from './politica';

const MIN = 60_000;

function fila(id: string, extra: Partial<EmailOutbox> = {}): EmailOutbox {
  return Object.assign(new EmailOutbox(), {
    emailOutboxId: id,
    distributorId: 'dist-1',
    type: 'ADMIN_NOTIFICATION',
    template: null,
    params: null,
    credential: false,
    recipientEmail: `${id}@dominio.com`,
    recipientMasked: 'x***@dominio.com',
    recipientUserId: null,
    subject: `Asunto ${id}`,
    html: '<p>hola</p>',
    text: 'hola',
    status: EstadoDelCorreo.PENDING,
    priority: 1,
    attempts: 0,
    maxAttempts: 8,
    nextAttemptAt: new Date(Date.now() - 1000),
    lockedUntil: null,
    expiresAt: new Date(Date.now() + 48 * 60 * MIN),
    lastError: null,
    lastErrorKind: null,
    attemptLog: [],
    providerMessageId: null,
    manualResends: 0,
    adminNotificationId: null,
    relatedOrderId: null,
    discardReason: null,
    ...extra,
  });
}

/**
 * Una «base» en memoria que entiende las sentencias del trabajador, para
 * probar la toma, el cierre y la recuperación sin Postgres.
 */
class BaseDeCorreos {
  filas = new Map<string, EmailOutbox>();
  consultas: Array<{ sql: string; params: unknown[] }> = [];
  fallarAlCerrar: string | null = null;
  /** Ids a los que otra instancia les «robó» la toma: ya no llevan nuestro token. */
  perderToma = new Set<string>();

  /** Lo que el worker usa para cerrar: una transacción que se deshace si falla. */
  manager = {
    transaction: async <T>(fn: (m: unknown) => Promise<T>): Promise<T> => {
      const foto = new Map(
        [...this.filas].map(([id, f]) => [
          id,
          Object.assign(new EmailOutbox(), f),
        ]),
      );
      try {
        return await fn({ query: this.query });
      } catch (error) {
        this.filas = foto;
        throw error;
      }
    },
  };

  agregar(...nuevas: EmailOutbox[]) {
    for (const f of nuevas) this.filas.set(f.emailOutboxId, f);
  }

  query = jest.fn((sql: string, params: unknown[] = []) => {
    this.consultas.push({ sql, params });
    if (sql.includes('FOR UPDATE SKIP LOCKED'))
      return Promise.resolve(this.tomar(sql, params));
    if (
      sql.includes('"email_outbox_id" = $1::uuid AND "lock_token" = $2::uuid')
    ) {
      const f = this.filas.get(params[0] as string);
      if (
        !f ||
        f.lockToken !== params[1] ||
        f.status !== EstadoDelCorreo.PENDING ||
        this.perderToma.has(f.emailOutboxId)
      )
        return Promise.resolve([]);
      f.lockedUntil = new Date(Date.now() + (params[2] as number));
      return Promise.resolve([{ email_outbox_id: f.emailOutboxId }]);
    }
    if (
      sql.includes('WHERE "lock_token" = $1::uuid AND "status" = \'pending\'')
    ) {
      const propias = [...this.filas.values()].filter(
        (f) =>
          f.lockToken === params[0] &&
          f.status === EstadoDelCorreo.PENDING &&
          !this.perderToma.has(f.emailOutboxId),
      );
      for (const f of propias)
        f.lockedUntil = new Date(Date.now() + (params[1] as number));
      return Promise.resolve(
        propias.map((f) => ({ email_outbox_id: f.emailOutboxId })),
      );
    }
    if (sql.includes(`"status" = 'sent'`))
      return Promise.resolve(
        this.cerrar(params, (f) => {
          f.status = EstadoDelCorreo.SENT;
          f.providerMessageId = params[1] as string | null;
        }),
      );
    if (sql.includes(`"status" = 'failed'`))
      return Promise.resolve(
        this.cerrar(params, (f) => {
          f.status = EstadoDelCorreo.FAILED;
          f.lastError = params[1] as string;
          f.lastErrorKind = params[2] as K;
        }),
      );
    if (sql.includes(`"status" = 'discarded'`))
      return Promise.resolve(
        this.cerrar(params, (f) => {
          f.status = EstadoDelCorreo.DISCARDED;
          f.discardReason = params[1] as MotivoDeDescarte;
        }),
      );
    if (sql.includes(`"next_attempt_at" = $3`))
      return Promise.resolve(
        this.cerrar(params, (f) => {
          f.attempts = params[1] as number;
          f.nextAttemptAt = params[2] as Date;
          f.lockedUntil = null;
          f.lastError = params[3] as string;
          f.lastErrorKind = params[4] as K;
        }),
      );
    return Promise.resolve([]);
  });

  findBy = jest.fn(
    (donde: { emailOutboxId: FindOperator<string>; lockToken: string }) => {
      const ids = donde.emailOutboxId.value as unknown as string[];
      return Promise.resolve(
        ids
          .map((id) => this.filas.get(id))
          .filter((f) => f && f.lockToken === donde.lockToken)
          // Una copia, como la que trae la base: no comparte estado con la fila guardada.
          .map((f) => Object.assign(new EmailOutbox(), f)),
      );
    },
  );

  private tomar(sql: string, params: unknown[]) {
    const solo = sql.includes('= $4::uuid') ? (params[3] as string) : null;
    const ahora = Date.now();
    const tomadas = [...this.filas.values()]
      .filter(
        (f) =>
          f.status === EstadoDelCorreo.PENDING &&
          f.nextAttemptAt.getTime() <= ahora &&
          (!f.lockedUntil || f.lockedUntil.getTime() < ahora) &&
          (!solo || f.emailOutboxId === solo),
      )
      .slice(0, params[0] as number);
    for (const f of tomadas) {
      f.lockedUntil = new Date(ahora + (params[1] as number));
      f.lockToken = params[2] as string;
      f.attempts += 1;
    }
    return tomadas.map((f) => ({ email_outbox_id: f.emailOutboxId }));
  }

  private cerrar(params: unknown[], aplicar: (f: EmailOutbox) => void) {
    const f = this.filas.get(params[0] as string);
    if (this.fallarAlCerrar === params[0]) {
      return Promise.reject(new Error('la base se cayó'));
    }
    // Cierra sólo quien todavía lleva el token de la toma (el último parámetro).
    if (
      !f ||
      f.status !== EstadoDelCorreo.PENDING ||
      f.lockToken !== params[params.length - 1]
    )
      return [];
    aplicar(f);
    f.lockedUntil = null;
    f.lockToken = null;
    return [{ email_outbox_id: f.emailOutboxId }];
  }
}

function armar(porSegundo = 1000) {
  const base = new BaseDeCorreos();
  const reservarTurno = jest.fn().mockResolvedValue(true);
  const entregar = jest.fn();
  const contenidoConCredencial = jest.fn();
  const registrar = jest.fn().mockResolvedValue(undefined);
  const trabajador = new EmailOutboxWorker(
    Object.assign(base, {
      manager: base.manager,
    }) as unknown as Repository<EmailOutbox>,
    { entregar } as unknown as EmailTransportPort,
    { contenidoConCredencial } as unknown as EmailService,
    {
      // El cierre y el registro van en la misma transacción (`registrarEn`).
      registrarEn: (_manager: unknown, ...resto: unknown[]) =>
        registrar(...resto) as Promise<void>,
    } as unknown as NotificationLogRecorder,
    {
      get: () => porSegundo,
    } as unknown as ConfigService,
    { reservarTurno } as unknown as RedisService,
  );
  entregar.mockImplementation(() => Promise.resolve({ providerId: 'msg-ok' }));
  return {
    base,
    trabajador,
    entregar,
    contenidoConCredencial,
    registrar,
    reservarTurno,
  };
}

describe('EmailOutboxWorker', () => {
  it('envía el correo, lo marca sent con el id del proveedor y deja una fila en el registro de avisos', async () => {
    const { base, trabajador, entregar, registrar } = armar();
    base.agregar(fila('a'));

    const resumen = await trabajador.procesarPendientes();

    expect(resumen).toEqual({
      sent: 1,
      retried: 0,
      failedFinal: 0,
      discarded: 0,
    });
    expect(entregar).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'a@dominio.com',
        subject: 'Asunto a',
        html: '<p>hola</p>',
        text: 'hola',
      }),
      { idempotencyKey: 'a:0' },
    );
    const a = base.filas.get('a')!;
    expect(a.status).toBe(EstadoDelCorreo.SENT);
    expect(a.providerMessageId).toBe('msg-ok');
    expect(registrar).toHaveBeenCalledTimes(1);
    expect(registrar).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'email',
        emailOutboxId: 'a',
        destino: 'a@dominio.com',
        contexto: expect.objectContaining({
          type: 'ADMIN_NOTIFICATION',
          distributorId: 'dist-1',
        }) as unknown,
      }),
      NotificationStatus.SENT,
      null,
    );
  });

  it('un correo que acompaña un aviso de la bandeja marca emailed_at al salir', async () => {
    const { base, trabajador } = armar();
    base.agregar(fila('a', { adminNotificationId: 'n1' }));
    await trabajador.procesarPendientes();
    const marca = base.consultas.find((c) =>
      c.sql.includes('"admin_notification"'),
    );
    expect(marca?.params).toEqual(['n1']);
    expect(marca?.sql).toContain('"emailed_at" IS NULL');
  });

  it('manda de a uno y por prioridad: la cuenta antes que el resumen', async () => {
    const { base, trabajador, entregar } = armar();
    base.agregar(
      fila('resumen', { priority: 2 }),
      fila('cuenta', { priority: 0 }),
      fila('operativo', { priority: 1 }),
    );
    await trabajador.procesarPendientes();
    const orden = entregar.mock.calls.map(
      ([m]) => (m as { subject: string }).subject,
    );
    expect(orden).toEqual([
      'Asunto cuenta',
      'Asunto operativo',
      'Asunto resumen',
    ]);
  });

  it('respeta el ritmo: a 2 por segundo no salen más de 2 en un segundo', async () => {
    jest.useFakeTimers();
    try {
      const { base, trabajador, entregar } = armar(2);
      for (let i = 0; i < 10; i++) base.agregar(fila(`c${i}`));
      const corrida = trabajador.procesarPendientes();
      await jest.advanceTimersByTimeAsync(0);
      expect(entregar).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(499);
      expect(entregar).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      expect(entregar).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(499);
      expect(entregar).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(4000);
      const r = await corrida;
      expect(r.sent).toBe(10);
    } finally {
      jest.useRealTimers();
    }
  });

  describe('429 del proveedor', () => {
    it('vuelve a pending con espera corta y NO gasta el intento', async () => {
      const { base, trabajador, entregar, registrar } = armar();
      entregar.mockRejectedValueOnce(
        new ErrorDeTransporte(K.RATE_LIMITED, 'Too many requests', 429),
      );
      base.agregar(fila('a', { attempts: 0 }));

      const antes = Date.now();
      const r = await trabajador.procesarPendientes();

      expect(r).toEqual({ sent: 0, retried: 1, failedFinal: 0, discarded: 0 });
      const a = base.filas.get('a')!;
      expect(a.status).toBe(EstadoDelCorreo.PENDING);
      expect(a.attempts).toBe(0);
      expect(a.lastErrorKind).toBe(K.RATE_LIMITED);
      const espera = a.nextAttemptAt.getTime() - antes;
      expect(espera).toBeGreaterThanOrEqual(
        ESPERA_POR_LIMITE_MS * (1 - JITTER) - 50,
      );
      expect(espera).toBeLessThanOrEqual(
        ESPERA_POR_LIMITE_MS * (1 + JITTER) + 500,
      );
      // Todavía no es un resultado final: nada en el registro de avisos.
      expect(registrar).not.toHaveBeenCalled();
    });

    it('en el siguiente tic, ya con turno, sale y queda sent', async () => {
      const { base, trabajador, entregar } = armar();
      entregar.mockRejectedValueOnce(
        new ErrorDeTransporte(K.RATE_LIMITED, 'x', 429),
      );
      base.agregar(fila('a'));
      await trabajador.procesarPendientes();
      base.filas.get('a')!.nextAttemptAt = new Date(Date.now() - 1);
      const r = await trabajador.procesarPendientes();
      expect(r.sent).toBe(1);
      expect(base.filas.get('a')!.status).toBe(EstadoDelCorreo.SENT);
      // Mismo correo, misma clave hacia Resend: el reintento no puede duplicar.
      const claves = entregar.mock.calls.map(
        ([, o]) => (o as { idempotencyKey: string }).idempotencyKey,
      );
      expect(claves).toEqual(['a:0', 'a:0']);
    });
  });

  describe('caída del proveedor', () => {
    it('reintenta con espera creciente y gasta el intento', async () => {
      const { base, trabajador, entregar } = armar();
      entregar.mockRejectedValue(
        new ErrorDeTransporte(K.PROVIDER_DOWN, 'boom', 503),
      );
      base.agregar(fila('a'));
      await trabajador.procesarPendientes();
      const a = base.filas.get('a')!;
      expect(a.status).toBe(EstadoDelCorreo.PENDING);
      expect(a.attempts).toBe(1);
      expect(a.nextAttemptAt.getTime() - Date.now()).toBeGreaterThan(20_000);
    });

    it('al agotar los intentos queda failed y deja la fila de fallo en el registro', async () => {
      const { base, trabajador, entregar, registrar } = armar();
      entregar.mockRejectedValue(
        new ErrorDeTransporte(K.PROVIDER_DOWN, 'boom', 503),
      );
      base.agregar(fila('a', { attempts: 7 })); // al tomarlo suma el octavo
      const r = await trabajador.procesarPendientes();
      expect(r.failedFinal).toBe(1);
      expect(base.filas.get('a')!.status).toBe(EstadoDelCorreo.FAILED);
      expect(registrar).toHaveBeenCalledWith(
        expect.anything(),
        NotificationStatus.FAILED,
        'boom',
      );
    });
  });

  describe('error permanente', () => {
    it('un destinatario inválido falla en el primer intento, sin reintento', async () => {
      const { base, trabajador, entregar, registrar } = armar();
      entregar.mockRejectedValue(
        new ErrorDeTransporte(K.INVALID_RECIPIENT, 'Invalid `to` field', 422),
      );
      base.agregar(fila('a'));
      const r = await trabajador.procesarPendientes();
      expect(r).toEqual({ sent: 0, retried: 0, failedFinal: 1, discarded: 0 });
      const a = base.filas.get('a')!;
      expect(a.status).toBe(EstadoDelCorreo.FAILED);
      expect(a.lastErrorKind).toBe(K.INVALID_RECIPIENT);
      expect(registrar).toHaveBeenCalledWith(
        expect.objectContaining({ emailOutboxId: 'a' }),
        NotificationStatus.FAILED,
        expect.stringContaining('Invalid'),
      );
      // Un segundo tic no lo vuelve a intentar.
      await trabajador.procesarPendientes();
      expect(entregar).toHaveBeenCalledTimes(1);
    });
  });

  describe('sin configuración', () => {
    it('sin RESEND_API_KEY se descarta como not_configured y el registro dice skipped', async () => {
      const { base, trabajador, entregar, registrar } = armar();
      entregar.mockRejectedValue(
        new ErrorDeTransporte(
          K.CONFIG,
          'sin RESEND_API_KEY',
          null,
          'not_configured',
        ),
      );
      base.agregar(fila('a'));
      const r = await trabajador.procesarPendientes();
      expect(r.discarded).toBe(1);
      expect(base.filas.get('a')!.discardReason).toBe(
        MotivoDeDescarte.NOT_CONFIGURED,
      );
      expect(registrar).toHaveBeenCalledWith(
        expect.anything(),
        NotificationStatus.SKIPPED,
        expect.any(String),
      );
    });

    it('una clave rechazada (config) reintenta sin gastar intentos', async () => {
      const { base, trabajador, entregar } = armar();
      entregar.mockRejectedValue(
        new ErrorDeTransporte(K.CONFIG, 'API key is invalid', 403),
      );
      base.agregar(fila('a', { attempts: 7 }));
      await trabajador.procesarPendientes();
      expect(base.filas.get('a')!.status).toBe(EstadoDelCorreo.PENDING);
    });
  });

  describe('vigencia', () => {
    it('un correo vencido no se manda: se descarta como expired', async () => {
      const { base, trabajador, entregar, registrar } = armar();
      base.agregar(fila('a', { expiresAt: new Date(Date.now() - 1000) }));
      const r = await trabajador.procesarPendientes();
      expect(r.discarded).toBe(1);
      expect(entregar).not.toHaveBeenCalled();
      expect(base.filas.get('a')!.discardReason).toBe(MotivoDeDescarte.EXPIRED);
      expect(registrar).toHaveBeenCalledWith(
        expect.anything(),
        NotificationStatus.DISCARDED,
        expect.stringContaining('Venció'),
      );
    });

    it('una credencial vencida (reseteo de 30 min) no se manda ni se genera su enlace', async () => {
      const { base, trabajador, entregar, contenidoConCredencial } = armar();
      base.agregar(
        fila('r', {
          type: 'PASSWORD_RESET',
          credential: true,
          template: 'password-reset',
          html: null,
          text: null,
          params: { email: 'r@dominio.com' },
          expiresAt: new Date(Date.now() - 1),
        }),
      );
      await trabajador.procesarPendientes();
      expect(contenidoConCredencial).not.toHaveBeenCalled();
      expect(entregar).not.toHaveBeenCalled();
      expect(base.filas.get('r')!.discardReason).toBe(MotivoDeDescarte.EXPIRED);
    });
  });

  describe('credencial', () => {
    const credencial = () =>
      fila('r', {
        type: 'PASSWORD_RESET',
        priority: 0,
        credential: true,
        template: 'password-reset',
        html: null,
        text: null,
        params: { email: 'r@dominio.com' },
        expiresAt: new Date(Date.now() + 30 * MIN),
      });

    it('regenera el enlace al enviar: el HTML sale con él pero la fila nunca lo guarda', async () => {
      const { base, trabajador, entregar, contenidoConCredencial } = armar();
      contenidoConCredencial.mockResolvedValue({
        asunto: 'Recuperá tu contraseña',
        html: '<a href="https://app/reset?oobCode=XYZ">link</a>',
        text: 'https://app/reset?oobCode=XYZ',
      });
      base.agregar(credencial());
      await trabajador.procesarPendientes();
      expect(contenidoConCredencial).toHaveBeenCalledWith(
        'password-reset',
        'r@dominio.com',
        { email: 'r@dominio.com' },
      );
      expect(entregar).toHaveBeenCalledWith(
        expect.objectContaining({
          html: expect.stringContaining('oobCode=XYZ') as string,
        }),
        // Estable por fila y reenvío: el enlace cambia entre intentos, la clave no.
        { idempotencyKey: 'r:0' },
      );
      const guardada = JSON.stringify(base.filas.get('r'));
      expect(guardada).not.toContain('oobCode');
    });

    it('si falla el envío, el error guardado es genérico (no el mensaje del proveedor)', async () => {
      const { base, trabajador, entregar, contenidoConCredencial } = armar();
      contenidoConCredencial.mockResolvedValue({
        asunto: 's',
        html: 'h',
        text: 't',
      });
      entregar.mockRejectedValue(
        new ErrorDeTransporte(
          K.INVALID_RECIPIENT,
          'https://app/reset?oobCode=XYZ roto',
          422,
        ),
      );
      base.agregar(credencial());
      await trabajador.procesarPendientes();
      expect(base.filas.get('r')!.lastError).toBe(
        'No se pudo enviar el correo',
      );
    });

    it('si Firebase está caído al armar el enlace, reintenta', async () => {
      const { base, trabajador, entregar, contenidoConCredencial } = armar();
      contenidoConCredencial.mockRejectedValue(
        new Error('Firebase no responde'),
      );
      base.agregar(credencial());
      const r = await trabajador.procesarPendientes();
      expect(r.retried).toBe(1);
      expect(entregar).not.toHaveBeenCalled();
    });

    it('si la cuenta ya no existe en Firebase, falla en el acto (no se arregla reintentando)', async () => {
      const { base, trabajador, contenidoConCredencial } = armar();
      contenidoConCredencial.mockRejectedValue(
        Object.assign(new Error('no user'), { code: 'auth/user-not-found' }),
      );
      base.agregar(credencial());
      const r = await trabajador.procesarPendientes();
      expect(r.failedFinal).toBe(1);
      expect(base.filas.get('r')!.lastErrorKind).toBe(K.RENDER);
    });

    it('una plantilla que no lleva credencial falla en el acto', async () => {
      const { base, trabajador, contenidoConCredencial } = armar();
      contenidoConCredencial.mockRejectedValue(
        Object.assign(new Error('x'), { code: CODIGO_DE_PLANTILLA_INVALIDA }),
      );
      base.agregar(credencial());
      const r = await trabajador.procesarPendientes();
      expect(r.failedFinal).toBe(1);
    });
  });

  describe('caída del proceso a mitad de un lote', () => {
    it('lo ya enviado no se repite y lo que quedó tomado se retoma con la MISMA clave de idempotencia', async () => {
      const { base, trabajador, entregar } = armar();
      base.agregar(fila('uno'), fila('dos'), fila('tres'));
      // La base se cae al cerrar «dos»: Resend lo aceptó, pero la fila queda pending y tomada.
      base.fallarAlCerrar = 'dos';

      const primera = await trabajador.procesarPendientes();
      expect(primera.sent).toBe(2); // «uno» y «tres»; «dos» no pudo cerrarse
      expect(base.filas.get('uno')!.status).toBe(EstadoDelCorreo.SENT);
      expect(base.filas.get('tres')!.status).toBe(EstadoDelCorreo.SENT);
      expect(base.filas.get('dos')!.status).toBe(EstadoDelCorreo.PENDING);

      // Mientras la toma está vigente nadie más lo toma.
      base.fallarAlCerrar = null;
      await trabajador.procesarPendientes();
      expect(entregar).toHaveBeenCalledTimes(3);

      // La toma vence (otra instancia, o el reinicio): se retoma.
      base.filas.get('dos')!.lockedUntil = new Date(Date.now() - 1);
      const segunda = await trabajador.procesarPendientes();
      expect(segunda.sent).toBe(1);

      const claves = entregar.mock.calls.map(
        ([, o]) => (o as { idempotencyKey: string }).idempotencyKey,
      );
      expect(claves.filter((c) => c === 'uno:0')).toHaveLength(1);
      expect(claves.filter((c) => c === 'tres:0')).toHaveLength(1);
      // «dos» se intentó dos veces con la misma clave: Resend no lo manda de nuevo.
      expect(claves.filter((c) => c === 'dos:0')).toHaveLength(2);
    });

    it('una falla de la base en un correo no frena a los demás', async () => {
      const { base, trabajador } = armar();
      base.agregar(fila('a'), fila('b'));
      base.fallarAlCerrar = 'a';
      const r = await trabajador.procesarPendientes();
      expect(r.sent).toBe(1);
      expect(base.filas.get('b')!.status).toBe(EstadoDelCorreo.SENT);
    });

    it('si la toma anterior se cayó en el último intento, no se manda otra vez: falla', async () => {
      const { base, trabajador, entregar } = armar();
      base.agregar(fila('a', { attempts: 8 })); // al tomarlo suma el noveno
      const r = await trabajador.procesarPendientes();
      expect(r.failedFinal).toBe(1);
      expect(entregar).not.toHaveBeenCalled();
    });
  });

  describe('toma', () => {
    it('no toma lo que tiene el turno en el futuro, ni lo cerrado, ni lo tomado por otro', async () => {
      const { base, trabajador, entregar } = armar();
      base.agregar(
        fila('futuro', { nextAttemptAt: new Date(Date.now() + 10 * MIN) }),
        fila('enviado', { status: EstadoDelCorreo.SENT }),
        fila('tomado', { lockedUntil: new Date(Date.now() + MIN) }),
        fila('libre'),
      );
      await trabajador.procesarPendientes();
      expect(entregar).toHaveBeenCalledTimes(1);
      expect(
        ((entregar.mock.calls as unknown[][])[0][0] as { subject: string })
          .subject,
      ).toBe('Asunto libre');
    });

    it('la sentencia de toma usa FOR UPDATE SKIP LOCKED y vence la toma a los 2 minutos', async () => {
      const { base, trabajador } = armar();
      await trabajador.procesarPendientes();
      const toma = base.consultas[0];
      expect(toma.sql).toContain('FOR UPDATE SKIP LOCKED');
      expect(toma.sql).toContain(`"status" = 'pending'`);
      expect(toma.sql).toContain('"next_attempt_at" <= now()');
      expect(toma.sql).toContain('"locked_until" < now()');
      expect(toma.params).toEqual([20, 120_000, expect.any(String)]);
      expect(toma.sql).toContain('"lock_token" = $3::uuid');
    });

    it('intentarYa toma sólo ese correo', async () => {
      const { base, trabajador, entregar } = armar();
      base.agregar(fila('a'), fila('b'));
      await trabajador.intentarYa('b');
      expect(entregar).toHaveBeenCalledTimes(1);
      expect(base.filas.get('a')!.status).toBe(EstadoDelCorreo.PENDING);
      expect(base.filas.get('b')!.status).toBe(EstadoDelCorreo.SENT);
    });

    it('si el lote anterior sigue corriendo, el tic se saltea (no se pisa a sí mismo)', async () => {
      const { base, trabajador, entregar } = armar();
      let liberar: () => void = () => undefined;
      entregar.mockImplementationOnce(
        () =>
          new Promise((resolver) => {
            liberar = () => resolver({ providerId: 'x' });
          }),
      );
      base.agregar(fila('a'));
      const primera = trabajador.procesarPendientes();
      await new Promise((r) => setImmediate(r));
      const segunda = await trabajador.procesarPendientes();
      expect(segunda).toEqual({
        sent: 0,
        retried: 0,
        failedFinal: 0,
        discarded: 0,
      });
      liberar();
      await primera;
    });
  });

  it('guarda los últimos 10 intentos en attempt_log', async () => {
    const { base, trabajador, entregar } = armar();
    entregar.mockRejectedValue(new ErrorDeTransporte(K.TIMEOUT, 'lento'));
    const viejos = Array.from({ length: 10 }, (_, i) => ({
      at: new Date(i).toISOString(),
      kind: K.TIMEOUT,
      error: 'x',
      ms: i,
    }));
    base.agregar(fila('a', { attemptLog: viejos, attempts: 1 }));
    await trabajador.procesarPendientes();
    const reintento = base.consultas.find((c) =>
      c.sql.includes('"next_attempt_at" = $3'),
    );
    const log = JSON.parse(reintento!.params[5] as string) as Array<{
      ms: number;
    }>;
    expect(log).toHaveLength(10);
    expect(log[0].ms).toBe(1); // se fue el más viejo
    expect(log[9]).toMatchObject({ kind: K.TIMEOUT, error: 'lento' });
  });

  describe('vuelta 2: clave estable, tope global, toma con token y cierre atómico', () => {
    const credencial = (id = 'r') =>
      fila(id, {
        type: 'PASSWORD_RESET',
        priority: 0,
        credential: true,
        template: 'password-reset',
        html: null,
        text: null,
        params: { email: 'r@dominio.com' },
        expiresAt: new Date(Date.now() + 30 * MIN),
      });

    it('una credencial retomada tras la caída sale con la MISMA clave hacia Resend (no duplica)', async () => {
      const { base, trabajador, entregar, contenidoConCredencial } = armar();
      contenidoConCredencial.mockResolvedValue({
        asunto: 's',
        html: 'h',
        text: 't',
      });
      base.agregar(credencial());
      base.fallarAlCerrar = 'r';
      await trabajador.procesarPendientes();
      base.fallarAlCerrar = null;
      base.filas.get('r')!.lockedUntil = new Date(Date.now() - 1);
      await trabajador.procesarPendientes();
      const claves = entregar.mock.calls.map(
        ([, o]) => (o as { idempotencyKey: string }).idempotencyKey,
      );
      expect(claves).toEqual(['r:0', 'r:0']);
    });

    it('si Resend dice que la clave ya se usó con otro contenido (otro enlace), el envío anterior ya salió: se cierra sent sin reenviar', async () => {
      const { base, trabajador, entregar, contenidoConCredencial } = armar();
      contenidoConCredencial.mockResolvedValue({
        asunto: 's',
        html: 'h',
        text: 't',
      });
      entregar.mockRejectedValue(
        new ErrorDeTransporte(K.UNKNOWN, 'otra carga', 409, CODIGO_YA_ACEPTADO),
      );
      base.agregar(credencial());
      const r = await trabajador.procesarPendientes();
      expect(r.sent).toBe(1);
      expect(base.filas.get('r')!.status).toBe(EstadoDelCorreo.SENT);
      expect(base.filas.get('r')!.providerMessageId).toBeNull();
    });

    it('pide el turno de envío compartido (Redis) con el intervalo del ritmo, antes de cada envío', async () => {
      const { base, trabajador, reservarTurno } = armar(2);
      base.agregar(fila('a'));
      await trabajador.procesarPendientes();
      expect(reservarTurno).toHaveBeenCalledWith(CLAVE_DEL_RITMO, 500);
    });

    it('si otra instancia tiene el turno compartido, espera y no manda hasta que se libera', async () => {
      jest.useFakeTimers();
      try {
        const { base, trabajador, entregar, reservarTurno } = armar(2);
        reservarTurno
          .mockResolvedValueOnce(false)
          .mockResolvedValueOnce(false)
          .mockResolvedValue(true);
        base.agregar(fila('a'));
        const corrida = trabajador.procesarPendientes();
        await jest.advanceTimersByTimeAsync(0);
        expect(entregar).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(300);
        await corrida;
        expect(entregar).toHaveBeenCalledTimes(1);
        expect(reservarTurno).toHaveBeenCalledTimes(3);
      } finally {
        jest.useRealTimers();
      }
    });

    it('el lote se acota por ritmo × toma: a 0,1 por segundo toma 6, no 20', async () => {
      const { base, trabajador } = armar(0.1);
      base.agregar(fila('a'));
      await trabajador.tomarLote();
      expect(base.consultas[0].params[0]).toBe(6);
      expect(armar(2).trabajador.tamanoDelLote()).toBe(20);
      expect(armar(10).trabajador.tamanoDelLote()).toBe(20);
      expect(armar(0.1).trabajador.tamanoDelLote()).toBe(6);
    });

    it('antes de cada envío renueva la toma de TODO lo que lleva su token', async () => {
      const { base, trabajador } = armar();
      base.agregar(fila('a'), fila('b'), fila('c'));
      await trabajador.procesarPendientes();
      const renovaciones = base.consultas.filter((c) =>
        c.sql.includes('WHERE "lock_token" = $1::uuid'),
      );
      expect(renovaciones).toHaveLength(3);
      expect(renovaciones[0].params[1]).toBe(120_000);
    });

    it('si le sacaron la toma a una fila (otra instancia), no la manda', async () => {
      const { base, trabajador, entregar } = armar();
      base.agregar(fila('a'), fila('b'));
      base.perderToma.add('a');
      const r = await trabajador.procesarPendientes();
      expect(r.sent).toBe(1);
      expect(
        (entregar.mock.calls as unknown[][]).map(
          (c) => (c[0] as { subject: string }).subject,
        ),
      ).toEqual(['Asunto b']);
    });

    it('si pierde la toma mientras espera el turno (otra instancia la retomó), no la manda', async () => {
      const { base, trabajador, entregar, reservarTurno } = armar();
      base.agregar(fila('a'));
      reservarTurno.mockImplementation(() => {
        base.filas.get('a')!.lockToken = 'token-de-otra-instancia';
        return Promise.resolve(true);
      });
      const r = await trabajador.procesarPendientes();
      expect(entregar).not.toHaveBeenCalled();
      expect(r.sent).toBe(0);
    });

    it('si la descartan a mano mientras espera el turno, no sale', async () => {
      const { base, trabajador, entregar, reservarTurno } = armar();
      base.agregar(fila('a'));
      reservarTurno.mockImplementation(() => {
        const f = base.filas.get('a')!;
        f.status = EstadoDelCorreo.DISCARDED;
        f.lockToken = null;
        return Promise.resolve(true);
      });
      await trabajador.procesarPendientes();
      expect(entregar).not.toHaveBeenCalled();
    });

    it('justo antes de mandar confirma y alarga la toma de esa fila con su token', async () => {
      const { base, trabajador } = armar();
      base.agregar(fila('a'));
      await trabajador.procesarPendientes();
      const confirmaciones = base.consultas.filter((c) =>
        c.sql.includes(
          '"email_outbox_id" = $1::uuid AND "lock_token" = $2::uuid',
        ),
      );
      expect(confirmaciones).toHaveLength(1);
      expect(confirmaciones[0].params[0]).toBe('a');
      expect(confirmaciones[0].params[2]).toBe(120_000);
    });

    it('si la toma cambia de dueño mientras se envía, el cierre no pisa a la otra instancia ni registra', async () => {
      const { base, trabajador, entregar, registrar } = armar();
      base.agregar(fila('a'));
      entregar.mockImplementation(() => {
        base.filas.get('a')!.lockToken = 'token-de-otra-instancia';
        return Promise.resolve({ providerId: 'x' });
      });
      const r = await trabajador.procesarPendientes();
      expect(r.sent).toBe(0);
      expect(base.filas.get('a')!.status).toBe(EstadoDelCorreo.PENDING);
      expect(registrar).not.toHaveBeenCalled();
    });

    it('todo cierre (enviado, fallado, descartado, reintento) está condicionado al token de la toma', async () => {
      const { base, trabajador, entregar } = armar();
      base.agregar(
        fila('ok'),
        fila('permanente'),
        fila('vencido', { expiresAt: new Date(Date.now() - 1) }),
        fila('reintento'),
      );
      entregar.mockImplementation((m: { subject: string }) => {
        if (m.subject === 'Asunto permanente')
          return Promise.reject(
            new ErrorDeTransporte(K.INVALID_RECIPIENT, 'x'),
          );
        if (m.subject === 'Asunto reintento')
          return Promise.reject(new ErrorDeTransporte(K.PROVIDER_DOWN, 'x'));
        return Promise.resolve({ providerId: 'x' });
      });
      await trabajador.procesarPendientes();
      const cierres = base.consultas.filter(
        (c) =>
          /SET "status" = '(sent|failed|discarded)'/.test(c.sql) ||
          c.sql.includes('SET "attempts" = $2'),
      );
      expect(cierres).toHaveLength(4);
      for (const c of cierres) {
        expect(c.sql).toMatch(/AND "lock_token" = \$\d+::uuid/);
        expect(c.params[c.params.length - 1]).toEqual(expect.any(String));
      }
    });

    it('el cierre y la fila del registro van en la misma transacción: si el registro falla, el correo sigue pendiente', async () => {
      const armado = armar();
      const { base, trabajador, entregar } = armado;
      base.agregar(fila('a'));
      const fallaElRegistro = new EmailOutboxWorker(
        base as unknown as Repository<EmailOutbox>,
        { entregar } as unknown as EmailTransportPort,
        {} as unknown as EmailService,
        {
          registrarEn: () => Promise.reject(new Error('no se pudo registrar')),
        } as unknown as NotificationLogRecorder,
        { get: () => 1000 } as unknown as ConfigService,
        {
          reservarTurno: () => Promise.resolve(true),
        } as unknown as RedisService,
      );
      void trabajador;
      const r = await fallaElRegistro.procesarPendientes();
      expect(r.sent).toBe(0);
      const a = base.filas.get('a')!;
      expect(a.status).toBe(EstadoDelCorreo.PENDING);
      expect(a.sentAt ?? null).toBeNull();
    });
  });
});
