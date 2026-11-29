import { ServiceUnavailableException } from '@nestjs/common';
import { SesionAuditService } from '../../audit/data/sesion-audit.service';
import { FirebaseAuthPort } from '../../firebase/ports/firebase-auth.port';
import { UsersService } from '../../users/users.service';
import { RequestSource } from '../enum/request-source.enum';
import { BaseDeSesionesFalsa } from '../testing/base-de-sesiones-falsa';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ControlDeSesionService } from './control-de-sesion.service';
import {
  MotivoDeCierreDeSesion,
  UserSession,
} from './entities/user-session.entity';
import { EVENTO_SESIONES_REEMPLAZADAS } from './sesion-reemplazada.event';
import {
  CuentaDeLaSesion,
  LATIDO_DE_SESION_MS,
  OrigenDeLaSesion,
  SesionesService,
  VIGENCIA_DE_SESION_MS,
} from './sesiones.service';

describe('SesionesService', () => {
  let base: BaseDeSesionesFalsa;
  let users: { marcarEmailVerificado: jest.Mock; findById: jest.Mock };
  let auditoria: { registrarIngreso: jest.Mock; registrarSalida: jest.Mock };
  let firebase: { revokeRefreshTokens: jest.Mock };
  let control: {
    exigida: jest.Mock;
    marcarCerradas: jest.Mock;
    marcarPendientes: jest.Mock;
  };
  let events: { emit: jest.Mock };
  let service: SesionesService;

  const T0 = new Date('2026-11-26T12:00:00Z');
  const despues = (ms: number) => new Date(T0.getTime() + ms);
  const MINUTO = 60_000;
  const DIA = 24 * 60 * MINUTO;
  /** `auth_time` del token: cuándo inició sesión en Firebase (segundos). */
  const INICIO = Math.floor(T0.getTime() / 1000) - 10;

  const ana: CuentaDeLaSesion = {
    userId: 'u-ana',
    email: 'ana@splg.com',
    emailVerified: false,
    authTime: INICIO,
  };
  const panel = (deviceId?: string): OrigenDeLaSesion => ({
    clientSource: RequestSource.ADMIN_PANEL,
    deviceId,
    ip: '10.0.0.1',
    userAgent: 'jest',
  });

  beforeEach(() => {
    base = new BaseDeSesionesFalsa();
    users = {
      marcarEmailVerificado: jest.fn(),
      findById: jest.fn().mockResolvedValue({ firebaseUid: 'uid-ana' }),
    };
    auditoria = { registrarIngreso: jest.fn(), registrarSalida: jest.fn() };
    firebase = { revokeRefreshTokens: jest.fn().mockResolvedValue(undefined) };
    control = {
      exigida: jest.fn().mockReturnValue(false),
      marcarCerradas: jest.fn().mockResolvedValue(undefined),
      marcarPendientes: jest.fn().mockResolvedValue(undefined),
    };
    events = { emit: jest.fn() };
    service = new SesionesService(
      base.dataSource,
      users as unknown as UsersService,
      auditoria as unknown as SesionAuditService,
      firebase as unknown as FirebaseAuthPort,
      control as unknown as ControlDeSesionService,
      events as unknown as EventEmitter2,
    );
  });

  /**
   * Una sesión abierta cargada directo en la base: el estado que dejaron los
   * ingresos de antes de la sesión única (varias abiertas por cuenta).
   */
  const sembrar = (datos: Partial<UserSession>): UserSession => {
    const fila = {
      sessionId: `sembrada-${base.sesiones.length + 1}`,
      userId: 'u-ana',
      clientSource: RequestSource.ADMIN_PANEL,
      deviceId: 'dispositivo-sembrado',
      createdAt: T0,
      lastSeenAt: T0,
      expiresAt: despues(VIGENCIA_DE_SESION_MS),
      authTime: new Date(INICIO * 1000),
      closedAt: null,
      closeReason: null,
      ip: null,
      userAgent: null,
      ...datos,
    } as UserSession;
    base.sesiones.push(fila);
    return fila;
  };

  describe('abrir', () => {
    it('la primera vez crea la sesión del dispositivo y asienta el Ingreso', async () => {
      const r = await service.abrir(ana, panel('dispositivo-1'), T0);

      expect(r).toMatchObject({ creada: true, ingreso: true });
      expect(base.sesiones).toHaveLength(1);
      expect(r.sesion).toMatchObject({
        userId: 'u-ana',
        clientSource: 'panel-app',
        deviceId: 'dispositivo-1',
        createdAt: T0,
        lastSeenAt: T0,
        expiresAt: despues(VIGENCIA_DE_SESION_MS),
        authTime: new Date(INICIO * 1000),
        closedAt: null,
        closeReason: null,
        ip: '10.0.0.1',
        userAgent: 'jest',
      });
      expect(auditoria.registrarIngreso).toHaveBeenCalledTimes(1);
      expect(auditoria.registrarIngreso).toHaveBeenCalledWith({
        ok: true,
        email: 'ana@splg.com',
        canal: 'panel',
        origen: 'panel-app',
        ip: '10.0.0.1',
      });
    });

    it('vence a los 30 días y el latido es de 5 minutos', () => {
      expect(VIGENCIA_DE_SESION_MS).toBe(30 * DIA);
      expect(LATIDO_DE_SESION_MS).toBe(5 * MINUTO);
    });

    it('el mismo dispositivo reusa la sesión: una sola fila y un solo Ingreso', async () => {
      const primera = await service.abrir(ana, panel('dispositivo-1'), T0);
      const segunda = await service.abrir(
        ana,
        panel('dispositivo-1'),
        despues(MINUTO),
      );
      const tercera = await service.abrir(
        ana,
        panel('dispositivo-1'),
        despues(2 * MINUTO),
      );

      expect(base.sesiones).toHaveLength(1);
      expect(segunda).toMatchObject({ creada: false, ingreso: false });
      expect(tercera).toMatchObject({ creada: false, ingreso: false });
      expect(segunda.sesion.sessionId).toBe(primera.sesion.sessionId);
      expect(tercera.sesion.sessionId).toBe(primera.sesion.sessionId);
      expect(auditoria.registrarIngreso).toHaveBeenCalledTimes(1);
    });

    it('antes de los 5 minutos no mueve last_seen_at; después sí, y corre el vencimiento', async () => {
      await service.abrir(ana, panel('dispositivo-1'), T0);

      const pronto = await service.abrir(
        ana,
        panel('dispositivo-1'),
        despues(LATIDO_DE_SESION_MS - 1),
      );
      expect(pronto.sesion.lastSeenAt).toEqual(T0);
      expect(pronto.sesion.expiresAt).toEqual(despues(VIGENCIA_DE_SESION_MS));

      const tarde = await service.abrir(
        ana,
        panel('dispositivo-1'),
        despues(LATIDO_DE_SESION_MS),
      );
      expect(tarde.sesion.lastSeenAt).toEqual(despues(LATIDO_DE_SESION_MS));
      expect(tarde.sesion.expiresAt).toEqual(
        despues(LATIDO_DE_SESION_MS + VIGENCIA_DE_SESION_MS),
      );
      // Un latido no es un ingreso.
      expect(tarde.ingreso).toBe(false);
      expect(auditoria.registrarIngreso).toHaveBeenCalledTimes(1);
    });

    it('un inicio de sesión más nuevo (auth_time) reusa la fila pero asienta otro Ingreso', async () => {
      await service.abrir(ana, panel('dispositivo-1'), T0);

      const otra = await service.abrir(
        { ...ana, authTime: INICIO + 3600 },
        panel('dispositivo-1'),
        despues(MINUTO),
      );

      expect(base.sesiones).toHaveLength(1);
      expect(otra).toMatchObject({ creada: false, ingreso: true });
      expect(otra.sesion.authTime).toEqual(new Date((INICIO + 3600) * 1000));
      expect(otra.sesion.lastSeenAt).toEqual(despues(MINUTO));
      expect(auditoria.registrarIngreso).toHaveBeenCalledTimes(2);
    });

    it('un token más viejo que el de la sesión no asienta Ingreso ni retrocede auth_time', async () => {
      await service.abrir(ana, panel('dispositivo-1'), T0);

      const vieja = await service.abrir(
        { ...ana, authTime: INICIO - 3600 },
        panel('dispositivo-1'),
        despues(MINUTO),
      );

      expect(vieja.ingreso).toBe(false);
      expect(vieja.sesion.authTime).toEqual(new Date(INICIO * 1000));
    });

    it('otro usuario con el mismo dispositivo: sesiones distintas, no se reemplazan', async () => {
      await service.abrir(ana, panel('dispositivo-1'), T0);
      const beto = await service.abrir(
        { ...ana, userId: 'u-beto', email: 'beto@splg.com' },
        panel('dispositivo-1'),
        T0,
      );

      expect(base.abiertas()).toHaveLength(2);
      expect(beto.reemplazadas).toEqual([]);
      expect(auditoria.registrarIngreso).toHaveBeenCalledTimes(2);
      expect(auditoria.registrarSalida).not.toHaveBeenCalled();
    });

    describe('sesión única', () => {
      it('otro dispositivo de la misma cuenta cierra la anterior con replaced, en la misma transacción', async () => {
        const vieja = await service.abrir(ana, panel('dispositivo-1'), T0);
        const nueva = await service.abrir(
          ana,
          panel('dispositivo-2'),
          despues(MINUTO),
        );

        expect(base.abiertas().map((s) => s.sessionId)).toEqual([
          nueva.sesion.sessionId,
        ]);
        expect(vieja.sesion).toMatchObject({
          closedAt: despues(MINUTO),
          closeReason: 'replaced',
        });
        expect(nueva.reemplazadas).toEqual([
          {
            sessionId: vieja.sesion.sessionId,
            userId: 'u-ana',
            clientSource: 'panel-app',
          },
        ]);
        expect(base.locksPedidos).toEqual([
          JSON.stringify(['u-ana']),
          JSON.stringify(['u-ana']),
        ]);
      });

      it('la reemplazada queda marcada en la caché, avisa a los sockets y asienta la Salida con motivo', async () => {
        const vieja = await service.abrir(ana, panel('dispositivo-1'), T0);
        await service.abrir(ana, panel('dispositivo-2'), despues(MINUTO));

        expect(control.marcarCerradas).toHaveBeenCalledWith(
          [
            {
              sessionId: vieja.sesion.sessionId,
              userId: 'u-ana',
              clientSource: 'panel-app',
            },
          ],
          MotivoDeCierreDeSesion.REPLACED,
        );
        expect(events.emit).toHaveBeenCalledWith(EVENTO_SESIONES_REEMPLAZADAS, {
          userId: 'u-ana',
          sessionIds: [vieja.sesion.sessionId],
        });
        expect(auditoria.registrarSalida).toHaveBeenCalledTimes(1);
        expect(auditoria.registrarSalida).toHaveBeenCalledWith({
          userId: 'u-ana',
          email: 'ana@splg.com',
          canal: 'panel',
          origen: 'panel-app',
          ip: '10.0.0.1',
          todosLosDispositivos: false,
          motivo: 'replaced',
        });
      });

      it('cierra todas las otras abiertas de la cuenta, de cualquier aplicación, y no las de otra cuenta', async () => {
        const a = sembrar({ deviceId: 'viejo-1' });
        const b = sembrar({
          deviceId: 'viejo-2',
          clientSource: RequestSource.CUSTOMER_APP,
        });
        const ajena = sembrar({ userId: 'u-beto', deviceId: 'viejo-1' });

        const r = await service.abrir(ana, panel('dispositivo-1'), T0);

        expect(r.reemplazadas.map((x) => x.sessionId)).toEqual([
          a.sessionId,
          b.sessionId,
        ]);
        expect(a.closeReason).toBe('replaced');
        expect(b.closeReason).toBe('replaced');
        expect(ajena.closedAt).toBeNull();
        expect(auditoria.registrarSalida).toHaveBeenCalledWith(
          expect.objectContaining({ canal: 'app', origen: 'customer-app' }),
        );
        expect(base.abiertas()).toHaveLength(2);
      });

      it('el mismo dispositivo reusa su sesión: no se reemplaza a sí mismo ni avisa nada', async () => {
        const a = await service.abrir(ana, panel('dispositivo-1'), T0);
        const b = await service.abrir(
          ana,
          panel('dispositivo-1'),
          despues(MINUTO),
        );

        expect(b.sesion.sessionId).toBe(a.sesion.sessionId);
        expect(b.reemplazadas).toEqual([]);
        expect(control.marcarCerradas).not.toHaveBeenCalled();
        expect(events.emit).not.toHaveBeenCalled();
        expect(auditoria.registrarSalida).not.toHaveBeenCalled();
      });

      it('dos ingresos simultáneos de dispositivos distintos dejan exactamente una abierta', async () => {
        const [uno, dos] = await Promise.all([
          service.abrir(ana, panel('dispositivo-1'), T0),
          service.abrir(ana, panel('dispositivo-2'), T0),
        ]);

        const abiertas = base.abiertas();
        expect(abiertas).toHaveLength(1);
        // El que tomó el lock segundo cerró al primero.
        const reemplazos = [uno, dos].map((r) => r.reemplazadas.length).sort();
        expect(reemplazos).toEqual([0, 1]);
      });

      it('diez ingresos a la vez de dispositivos distintos: una sola abierta', async () => {
        await Promise.all(
          Array.from({ length: 10 }, (_, i) =>
            service.abrir(ana, panel(`dispositivo-${i}`), T0),
          ),
        );

        expect(base.abiertas()).toHaveLength(1);
        expect(
          base.sesiones.filter(
            (s) => s.closeReason === MotivoDeCierreDeSesion.REPLACED,
          ),
        ).toHaveLength(9);
      });

      it('marca pendientes en la caché las que va a cerrar ANTES de escribir', async () => {
        const vieja = await service.abrir(ana, panel('dispositivo-1'), T0);
        control.marcarPendientes.mockImplementation(() => {
          // En este momento la base todavía la tiene abierta.
          expect(vieja.sesion.closedAt).toBeNull();
          return Promise.resolve();
        });

        await service.abrir(ana, panel('dispositivo-2'), despues(MINUTO));

        expect(control.marcarPendientes).toHaveBeenCalledWith([
          {
            sessionId: vieja.sesion.sessionId,
            userId: 'u-ana',
            clientSource: 'panel-app',
          },
        ]);
      });

      it('si la caché no se puede asegurar: 503 y no se aplica (la vieja sigue abierta, la nueva no se crea, nada se avisa)', async () => {
        const vieja = await service.abrir(ana, panel('dispositivo-1'), T0);
        control.marcarPendientes.mockRejectedValue(
          Object.assign(new Error('503'), { status: 503 }),
        );

        await expect(
          service.abrir(ana, panel('dispositivo-2'), despues(MINUTO)),
        ).rejects.toMatchObject({ status: 503 });

        expect(base.abiertas().map((s) => s.sessionId)).toEqual([
          vieja.sesion.sessionId,
        ]);
        expect(events.emit).not.toHaveBeenCalled();
        expect(auditoria.registrarSalida).not.toHaveBeenCalled();
      });

      it('la salida también marca pendiente antes de cerrar y, sin caché, no cierra', async () => {
        await service.abrir(ana, panel('dispositivo-1'), T0);
        control.marcarPendientes.mockRejectedValue(new Error('redis caído'));

        await expect(
          service.cerrar(ana, panel('dispositivo-1'), {}, despues(MINUTO)),
        ).rejects.toThrow('redis caído');
        expect(base.abiertas()).toHaveLength(1);
      });

      it('la salida toma el mismo lock por usuario que el ingreso', async () => {
        await service.cerrar(ana, panel('dispositivo-1'));
        expect(base.locksPedidos).toEqual([JSON.stringify(['u-ana'])]);
      });

      describe('con la sesión única exigida', () => {
        beforeEach(() => control.exigida.mockReturnValue(true));

        it('el reemplazado tampoco vuelve inventando otro deviceId: la barrera es de la cuenta y la aplicación', async () => {
          await service.abrir(ana, panel('dispositivo-1'), T0);
          const ultimo = await service.abrir(
            { ...ana, authTime: INICIO + 60 },
            panel('dispositivo-2'),
            despues(MINUTO),
          );

          for (const otro of ['dispositivo-nuevo', undefined]) {
            await expect(
              service.abrir(ana, panel(otro), despues(2 * MINUTO)),
            ).rejects.toMatchObject({
              status: 401,
              response: { code: 'SESSION_REPLACED' },
            });
          }
          expect(base.abiertas().map((s) => s.sessionId)).toEqual([
            ultimo.sesion.sessionId,
          ]);
        });

        it('el mismo auth_time que la reemplazada más nueva no alcanza: tiene que ser estrictamente posterior', async () => {
          await service.abrir(ana, panel('dispositivo-1'), T0);
          await service.abrir(ana, panel('dispositivo-2'), despues(MINUTO));

          await expect(
            service.abrir(ana, panel('dispositivo-3'), despues(2 * MINUTO)),
          ).rejects.toMatchObject({ response: { code: 'SESSION_REPLACED' } });
          const r = await service.abrir(
            { ...ana, authTime: INICIO + 1 },
            panel('dispositivo-3'),
            despues(2 * MINUTO),
          );
          expect(r.creada).toBe(true);
        });

        it('un token sin auth_time no abre después de un reemplazo', async () => {
          await service.abrir(ana, panel('dispositivo-1'), T0);
          await service.abrir(
            { ...ana, authTime: INICIO + 60 },
            panel('dispositivo-2'),
            despues(MINUTO),
          );
          await expect(
            service.abrir(
              { ...ana, authTime: undefined },
              panel('dispositivo-3'),
              despues(2 * MINUTO),
            ),
          ).rejects.toMatchObject({ response: { code: 'SESSION_REPLACED' } });
        });

        it('el reemplazo de otra aplicación no frena a esta', async () => {
          sembrar({
            clientSource: RequestSource.CUSTOMER_APP,
            closedAt: T0,
            closeReason: MotivoDeCierreDeSesion.REPLACED,
            authTime: new Date((INICIO + 999) * 1000),
          });
          const r = await service.abrir(ana, panel('dispositivo-1'), T0);
          expect(r.creada).toBe(true);
        });

        it('«salir de todos» gana: un token de antes del corte no abre ninguna sesión (401 SESSION_CLOSED)', async () => {
          await service.abrir(ana, panel('dispositivo-1'), T0);
          await service.cerrar(
            ana,
            panel('dispositivo-1'),
            { revokeAll: true },
            despues(MINUTO),
          );

          for (const dispositivo of ['dispositivo-1', 'dispositivo-2']) {
            await expect(
              service.abrir(ana, panel(dispositivo), despues(2 * MINUTO)),
            ).rejects.toMatchObject({
              status: 401,
              response: { code: 'SESSION_CLOSED' },
            });
          }
          const nuevo = Math.floor(despues(MINUTO).getTime() / 1000) + 1;
          const r = await service.abrir(
            { ...ana, authTime: nuevo },
            panel('dispositivo-2'),
            despues(2 * MINUTO),
          );
          expect(r.creada).toBe(true);
        });

        it('«salir de todos» sin sesiones abiertas igual deja su corte', async () => {
          const r = await service.cerrar(
            ana,
            panel('dispositivo-1'),
            { revokeAll: true },
            T0,
          );

          expect(r.closedSessions).toBe(0);
          expect(base.sesiones).toEqual([
            expect.objectContaining({
              userId: 'u-ana',
              closedAt: T0,
              closeReason: 'logout_all',
            }),
          ]);
          await expect(
            service.abrir(ana, panel('dispositivo-1'), despues(MINUTO)),
          ).rejects.toMatchObject({ response: { code: 'SESSION_CLOSED' } });
        });

        it('un ingreso y un «salir de todos» a la vez: con el token de antes no queda ninguna abierta, en ningún orden', async () => {
          for (const primero of ['abrir', 'cerrar'] as const) {
            base = new BaseDeSesionesFalsa();
            service = new SesionesService(
              base.dataSource,
              users as unknown as UsersService,
              auditoria as unknown as SesionAuditService,
              firebase as unknown as FirebaseAuthPort,
              control as unknown as ControlDeSesionService,
              events as unknown as EventEmitter2,
            );
            const abrir = () =>
              service.abrir(ana, panel('dispositivo-2'), T0).then(
                () => 'abrió',
                () => 'rechazado',
              );
            const cerrar = () =>
              service
                .cerrar(ana, panel('dispositivo-1'), { revokeAll: true }, T0)
                .then(() => 'cerró');
            const resultados = await Promise.all(
              primero === 'abrir' ? [abrir(), cerrar()] : [cerrar(), abrir()],
            );

            expect([primero, base.abiertas().length]).toEqual([primero, 0]);
            expect(resultados).toContain('cerró');
          }
        });

        it('el dispositivo reemplazado no vuelve con el mismo inicio de sesión: 401 SESSION_REPLACED y no echa al último', async () => {
          await service.abrir(ana, panel('dispositivo-1'), T0);
          const ultimo = await service.abrir(
            { ...ana, authTime: INICIO + 60 },
            panel('dispositivo-2'),
            despues(MINUTO),
          );

          await expect(
            service.abrir(ana, panel('dispositivo-1'), despues(2 * MINUTO)),
          ).rejects.toMatchObject({
            status: 401,
            response: { code: 'SESSION_REPLACED' },
          });
          expect(base.abiertas().map((s) => s.sessionId)).toEqual([
            ultimo.sesion.sessionId,
          ]);
          expect(control.exigida).toHaveBeenCalledWith('panel-app');
        });

        it('con un inicio de sesión posterior sí vuelve, y el reemplazado es el otro', async () => {
          await service.abrir(ana, panel('dispositivo-1'), T0);
          const otro = await service.abrir(
            { ...ana, authTime: INICIO + 60 },
            panel('dispositivo-2'),
            despues(MINUTO),
          );

          const vuelta = await service.abrir(
            { ...ana, authTime: INICIO + 120 },
            panel('dispositivo-1'),
            despues(2 * MINUTO),
          );

          expect(vuelta.creada).toBe(true);
          expect(vuelta.reemplazadas.map((r) => r.sessionId)).toEqual([
            otro.sesion.sessionId,
          ]);
        });

        it('si la última del dispositivo se cerró por salida (no reemplazo), vuelve con el mismo inicio', async () => {
          await service.abrir(ana, panel('dispositivo-1'), T0);
          await service.cerrar(
            ana,
            panel('dispositivo-1'),
            {},
            despues(MINUTO),
          );

          const vuelta = await service.abrir(
            ana,
            panel('dispositivo-1'),
            despues(2 * MINUTO),
          );
          expect(vuelta.creada).toBe(true);
        });
      });

      it('sin la exigencia, el reemplazado vuelve con el mismo token (clientes que no conocen SESSION_REPLACED)', async () => {
        await service.abrir(ana, panel('dispositivo-1'), T0);
        await service.abrir(
          { ...ana, authTime: INICIO + 60 },
          panel('dispositivo-2'),
          despues(MINUTO),
        );

        const vuelta = await service.abrir(
          ana,
          panel('dispositivo-1'),
          despues(2 * MINUTO),
        );
        expect(vuelta.creada).toBe(true);
        expect(base.abiertas()).toHaveLength(1);
      });
    });

    it('sin deviceId: una sola sesión por usuario y aplicación', async () => {
      const a = await service.abrir(ana, panel(), T0);
      const b = await service.abrir(ana, panel(), despues(MINUTO));

      expect(base.sesiones).toHaveLength(1);
      expect(a.sesion.deviceId).toBe('');
      expect(b.sesion.sessionId).toBe(a.sesion.sessionId);
    });

    it('dos pedidos a la vez del mismo dispositivo: el índice único deja una sola y los dos la reusan', async () => {
      // El otro pedido inserta la suya justo antes de este INSERT.
      base.antesDeInsertar = () => {
        base.sesiones.push({
          sessionId: 'sesion-del-otro',
          userId: 'u-ana',
          clientSource: RequestSource.ADMIN_PANEL,
          deviceId: 'dispositivo-1',
          createdAt: T0,
          lastSeenAt: T0,
          expiresAt: despues(VIGENCIA_DE_SESION_MS),
          authTime: new Date(INICIO * 1000),
          closedAt: null,
          closeReason: null,
          ip: null,
          userAgent: null,
        });
      };

      const r = await service.abrir(ana, panel('dispositivo-1'), T0);

      expect(base.sesiones).toHaveLength(1);
      expect(r.sesion.sessionId).toBe('sesion-del-otro');
      // El Ingreso lo asentó el pedido que creó la sesión.
      expect(r).toMatchObject({ creada: false, ingreso: false });
    });

    it('una sesión vencida no se reusa: se cierra como vencida y se abre otra', async () => {
      const vieja = await service.abrir(ana, panel('dispositivo-1'), T0);

      const nueva = await service.abrir(
        ana,
        panel('dispositivo-1'),
        despues(VIGENCIA_DE_SESION_MS),
      );

      expect(base.sesiones).toHaveLength(2);
      expect(vieja.sesion).toMatchObject({
        closedAt: despues(VIGENCIA_DE_SESION_MS),
        closeReason: 'expired',
      });
      expect(nueva).toMatchObject({ creada: true, ingreso: true });
      expect(nueva.sesion.sessionId).not.toBe(vieja.sesion.sessionId);
      expect(base.abiertas()).toHaveLength(1);
    });

    it('un milisegundo antes de vencer todavía se reusa', async () => {
      const vieja = await service.abrir(ana, panel('dispositivo-1'), T0);

      const misma = await service.abrir(
        ana,
        panel('dispositivo-1'),
        despues(VIGENCIA_DE_SESION_MS - 1),
      );

      expect(misma.sesion.sessionId).toBe(vieja.sesion.sessionId);
      expect(base.sesiones).toHaveLength(1);
    });

    it('después de salir, volver a entrar abre una sesión nueva', async () => {
      const primera = await service.abrir(ana, panel('dispositivo-1'), T0);
      await service.cerrar(ana, panel('dispositivo-1'), {}, despues(MINUTO));

      const segunda = await service.abrir(
        ana,
        panel('dispositivo-1'),
        despues(2 * MINUTO),
      );

      expect(segunda).toMatchObject({ creada: true, ingreso: true });
      expect(segunda.sesion.sessionId).not.toBe(primera.sesion.sessionId);
      expect(base.sesiones).toHaveLength(2);
    });

    it('sincroniza email_verified sólo si el token lo trae verificado', async () => {
      await service.abrir(ana, panel('dispositivo-1'), T0);
      expect(users.marcarEmailVerificado).not.toHaveBeenCalled();

      await service.abrir(
        { ...ana, emailVerified: true },
        panel('dispositivo-1'),
        despues(MINUTO),
      );
      expect(users.marcarEmailVerificado).toHaveBeenCalledWith('u-ana');
    });

    it('una app es canal «app» en la auditoría', async () => {
      await service.abrir(
        ana,
        { ...panel('dispositivo-1'), clientSource: RequestSource.DELIVERY_APP },
        T0,
      );

      expect(auditoria.registrarIngreso).toHaveBeenCalledWith(
        expect.objectContaining({ canal: 'app', origen: 'delivery-app' }),
      );
    });

    it('recorta la ip y el user agent a lo que entra en la columna', async () => {
      const r = await service.abrir(
        ana,
        {
          ...panel('dispositivo-1'),
          ip: 'x'.repeat(60),
          userAgent: 'y'.repeat(300),
        },
        T0,
      );

      expect(r.sesion.ip).toHaveLength(45);
      expect(r.sesion.userAgent).toHaveLength(255);
    });
  });

  describe('cerrar', () => {
    it('cierra la sesión del dispositivo, la marca en la caché y asienta la Salida', async () => {
      const { sesion } = await service.abrir(ana, panel('dispositivo-1'), T0);
      sembrar({ deviceId: 'dispositivo-2' });

      const r = await service.cerrar(
        ana,
        panel('dispositivo-1'),
        {},
        despues(MINUTO),
      );

      expect(r).toEqual({
        closedSessions: 1,
        pushTokenUnlinked: false,
        tokensRevoked: false,
      });
      expect(sesion).toMatchObject({
        closedAt: despues(MINUTO),
        closeReason: 'logout',
      });
      // La del otro dispositivo sigue abierta.
      expect(base.abiertas().map((s) => s.deviceId)).toEqual(['dispositivo-2']);
      expect(control.marcarCerradas).toHaveBeenLastCalledWith(
        [
          {
            sessionId: sesion.sessionId,
            userId: 'u-ana',
            clientSource: 'panel-app',
          },
        ],
        MotivoDeCierreDeSesion.LOGOUT,
      );
      expect(auditoria.registrarSalida).toHaveBeenCalledWith({
        userId: 'u-ana',
        email: 'ana@splg.com',
        canal: 'panel',
        origen: 'panel-app',
        ip: '10.0.0.1',
        todosLosDispositivos: false,
      });
      expect(firebase.revokeRefreshTokens).not.toHaveBeenCalled();
    });

    it('no cierra la sesión de otro usuario ni la de otra aplicación con el mismo deviceId', async () => {
      await service.abrir(
        { ...ana, userId: 'u-beto', email: 'beto@splg.com' },
        panel('dispositivo-1'),
        T0,
      );
      await service.abrir(
        ana,
        { ...panel('dispositivo-1'), clientSource: RequestSource.CUSTOMER_APP },
        T0,
      );

      const r = await service.cerrar(ana, panel('dispositivo-1'));

      expect(r.closedSessions).toBe(0);
      expect(base.abiertas()).toHaveLength(2);
    });

    it('es idempotente: la segunda vez no cierra ni asienta nada', async () => {
      await service.abrir(ana, panel('dispositivo-1'), T0);
      await service.cerrar(ana, panel('dispositivo-1'));

      const r = await service.cerrar(ana, panel('dispositivo-1'));

      expect(r.closedSessions).toBe(0);
      expect(auditoria.registrarSalida).toHaveBeenCalledTimes(1);
    });

    it('revokeAll: cierra todas las sesiones de la cuenta (no las de otros) y revoca los tokens', async () => {
      await service.abrir(ana, panel('dispositivo-1'), T0);
      sembrar({
        deviceId: 'celular',
        clientSource: RequestSource.CUSTOMER_APP,
      });
      await service.abrir(
        { ...ana, userId: 'u-beto', email: 'beto@splg.com' },
        panel('dispositivo-1'),
        T0,
      );

      const r = await service.cerrar(ana, panel('dispositivo-1'), {
        revokeAll: true,
      });

      expect(r).toEqual({
        closedSessions: 2,
        pushTokenUnlinked: false,
        tokensRevoked: true,
      });
      expect(base.abiertas().map((s) => s.userId)).toEqual(['u-beto']);
      expect(
        base.sesiones
          .filter((s) => s.userId === 'u-ana')
          .map((s) => s.closeReason),
      ).toEqual(['logout_all', 'logout_all']);
      expect(control.marcarCerradas).toHaveBeenLastCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ clientSource: 'customer-app' }),
        ]),
        MotivoDeCierreDeSesion.LOGOUT_ALL,
      );
      expect(firebase.revokeRefreshTokens).toHaveBeenCalledWith('uid-ana');
      expect(auditoria.registrarSalida).toHaveBeenCalledWith(
        expect.objectContaining({ todosLosDispositivos: true }),
      );
    });

    it('revokeAll sin sesiones abiertas: igual revoca y asienta la Salida', async () => {
      const r = await service.cerrar(ana, panel(), { revokeAll: true });

      expect(r).toMatchObject({ closedSessions: 0, tokensRevoked: true });
      expect(auditoria.registrarSalida).toHaveBeenCalledTimes(1);
    });

    it('revokeAll de una cuenta sin uid de Firebase: no hay nada que revocar', async () => {
      users.findById.mockResolvedValue({ firebaseUid: undefined });

      const r = await service.cerrar(ana, panel(), { revokeAll: true });

      expect(r.tokensRevoked).toBe(false);
      expect(firebase.revokeRefreshTokens).not.toHaveBeenCalled();
    });

    it('revokeAll con Firebase caído: 503, con las sesiones ya cerradas', async () => {
      await service.abrir(ana, panel('dispositivo-1'), T0);
      firebase.revokeRefreshTokens.mockRejectedValue(new Error('timeout'));

      await expect(
        service.cerrar(ana, panel('dispositivo-1'), { revokeAll: true }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);

      expect(base.abiertas()).toHaveLength(0);
    });

    it('desvincula el token de push sólo si es el que manda el dispositivo', async () => {
      base.clientes.push({ userId: 'u-ana', notificationToken: 'token-1' });
      base.clientes.push({ userId: 'u-beto', notificationToken: 'token-1' });

      const otro = await service.cerrar(ana, panel(), {
        notificationToken: 'token-de-otro-telefono',
      });
      expect(otro.pushTokenUnlinked).toBe(false);
      expect(base.clientes[0].notificationToken).toBe('token-1');

      const propio = await service.cerrar(ana, panel(), {
        notificationToken: 'token-1',
      });
      expect(propio.pushTokenUnlinked).toBe(true);
      expect(base.clientes[0].notificationToken).toBeNull();
      // El mismo token en la cuenta de otro no se toca.
      expect(base.clientes[1].notificationToken).toBe('token-1');
    });

    it('desvincula el token de push de un chofer', async () => {
      base.choferes.push({ userId: 'u-ana', notificationToken: 'token-1' });

      const r = await service.cerrar(ana, panel(), {
        notificationToken: 'token-1',
      });

      expect(r.pushTokenUnlinked).toBe(true);
      expect(base.choferes[0].notificationToken).toBeNull();
    });

    it('sin notificationToken no toca ningún token de push', async () => {
      base.clientes.push({ userId: 'u-ana', notificationToken: 'token-1' });

      await service.cerrar(ana, panel());

      expect(base.clientes[0].notificationToken).toBe('token-1');
    });
  });
});
