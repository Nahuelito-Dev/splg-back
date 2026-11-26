import { ServiceUnavailableException } from '@nestjs/common';
import { SesionAuditService } from '../../audit/data/sesion-audit.service';
import { FirebaseAuthPort } from '../../firebase/ports/firebase-auth.port';
import { UsersService } from '../../users/users.service';
import { RequestSource } from '../enum/request-source.enum';
import { BaseDeSesionesFalsa } from '../testing/base-de-sesiones-falsa';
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
    service = new SesionesService(
      base.dataSource,
      users as unknown as UsersService,
      auditoria as unknown as SesionAuditService,
      firebase as unknown as FirebaseAuthPort,
    );
  });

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

    it('otro dispositivo, otra aplicación u otro usuario: sesiones distintas', async () => {
      await service.abrir(ana, panel('dispositivo-1'), T0);
      await service.abrir(ana, panel('dispositivo-2'), T0);
      await service.abrir(
        ana,
        { ...panel('dispositivo-1'), clientSource: RequestSource.CUSTOMER_APP },
        T0,
      );
      await service.abrir(
        { ...ana, userId: 'u-beto', email: 'beto@splg.com' },
        panel('dispositivo-1'),
        T0,
      );

      expect(base.abiertas()).toHaveLength(4);
      expect(auditoria.registrarIngreso).toHaveBeenCalledTimes(4);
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
    it('cierra la sesión del dispositivo y asienta la Salida', async () => {
      const { sesion } = await service.abrir(ana, panel('dispositivo-1'), T0);
      await service.abrir(ana, panel('dispositivo-2'), T0);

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
      await service.abrir(
        ana,
        { ...panel('celular'), clientSource: RequestSource.CUSTOMER_APP },
        T0,
      );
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
