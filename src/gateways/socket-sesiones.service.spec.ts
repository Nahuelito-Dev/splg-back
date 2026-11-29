import type { Namespace } from 'socket.io';
import { SocketSesionesService } from './socket-sesiones.service';
import type { AdminGateway } from './admin.gateway';
import type { CustomersGateway } from './customers.gateway';
import type { DriversGateway } from './drivers.gateway';
import { AccesoRevocadoEvent } from '../common/events/acceso-revocado.event';
import { EmpresaSuspendidaEvent } from '../common/events/empresa-suspendida.event';
import { SesionesReemplazadasEvent } from '../auth/sesion/sesion-reemplazada.event';
import type { ControlDeSesionService } from '../auth/sesion/control-de-sesion.service';
import { MotivoDeCierreDeSesion } from '../auth/sesion/entities/user-session.entity';

/**
 * La identidad del socket se resuelve una vez; esto la mantiene vigente: corta
 * las conexiones con el token vencido y, en el momento, las de un usuario
 * bloqueado o dado de baja.
 */
describe('SocketSesionesService', () => {
  const AHORA = 1_800_000_000_000;

  const socket = (
    expiraEn: number | null | undefined,
    sessionId: string | null = null,
  ) => ({
    data: expiraEn === undefined ? {} : { identidad: { expiraEn, sessionId } },
    emit: jest.fn(),
    disconnect: jest.fn(),
  });
  let control: { cerradasEnLaBase: jest.Mock };
  beforeEach(() => {
    control = { cerradasEnLaBase: jest.fn().mockResolvedValue(new Map()) };
  });

  const espacio = (sockets: ReturnType<typeof socket>[]) => {
    const sala = { emit: jest.fn(), disconnectSockets: jest.fn() };
    return {
      sockets: new Map(sockets.map((s, i) => [String(i), s])),
      to: jest.fn(() => sala),
      in: jest.fn(() => sala),
      sala,
    };
  };

  const armar = (
    admin: ReturnType<typeof espacio>,
    clientes: ReturnType<typeof espacio>,
    choferes: ReturnType<typeof espacio>,
  ) =>
    new SocketSesionesService(
      { server: admin as unknown as Namespace } as AdminGateway,
      { server: clientes as unknown as Namespace } as CustomersGateway,
      { server: choferes as unknown as Namespace } as DriversGateway,
      control as unknown as ControlDeSesionService,
    );

  it('corta sólo las conexiones con el token vencido, avisando antes', () => {
    const vencido = socket(AHORA - 1);
    const justo = socket(AHORA);
    const vigente = socket(AHORA + 60_000);
    const sinVencimiento = socket(null);
    const sinIdentidad = socket(undefined);
    const service = armar(
      espacio([vencido, vigente]),
      espacio([justo, sinVencimiento]),
      espacio([sinIdentidad]),
    );

    expect(service.cortarSesionesVencidas(AHORA)).toBe(2);

    for (const s of [vencido, justo]) {
      expect(s.emit).toHaveBeenCalledWith(
        'server:session-expired',
        expect.anything(),
      );
      expect(s.disconnect).toHaveBeenCalled();
    }
    for (const s of [vigente, sinVencimiento, sinIdentidad]) {
      expect(s.emit).not.toHaveBeenCalled();
      expect(s.disconnect).not.toHaveBeenCalled();
    }
  });

  it('sin servidor de sockets (seed, CLI) no hace nada', () => {
    const service = new SocketSesionesService(
      {} as AdminGateway,
      {} as CustomersGateway,
      {} as DriversGateway,
      control as unknown as ControlDeSesionService,
    );
    expect(service.cortarSesionesVencidas(AHORA)).toBe(0);
    expect(() =>
      service.revocar(new AccesoRevocadoEvent('u-1', 'baja')),
    ).not.toThrow();
  });

  it('al reemplazar sesiones corta la sala de cada una en los tres namespaces, con session:replaced antes', () => {
    const espacios = [espacio([]), espacio([]), espacio([])];
    const service = armar(espacios[0], espacios[1], espacios[2]);

    service.cortarReemplazadas(
      new SesionesReemplazadasEvent('u-1', ['ID-A', 'id-b']),
    );

    for (const e of espacios) {
      expect(e.to.mock.calls).toEqual([['sesion:id-a'], ['sesion:id-b']]);
      expect(e.in.mock.calls).toEqual([['sesion:id-a'], ['sesion:id-b']]);
      expect(e.sala.emit).toHaveBeenCalledWith('session:replaced', {
        code: 'SESSION_REPLACED',
        message: expect.any(String) as string,
      });
      expect(e.sala.disconnectSockets).toHaveBeenCalledTimes(2);
      // Ni la sala del usuario: sus otras conexiones (la sesión nueva) siguen.
      expect(e.to).not.toHaveBeenCalledWith('usuario:u-1');
    }
  });

  describe('revisión periódica de la sesión (evento perdido)', () => {
    it('corta las conexiones cuya sesión la base ya tiene cerrada, con el aviso según el motivo', async () => {
      const reemplazada = socket(AHORA + 60_000, 'sesion-a');
      const otraDeLaMisma = socket(AHORA + 60_000, 'sesion-a');
      const cerrada = socket(AHORA + 60_000, 'sesion-b');
      const abierta = socket(AHORA + 60_000, 'sesion-c');
      const sinSesion = socket(AHORA + 60_000);
      control.cerradasEnLaBase.mockResolvedValue(
        new Map([
          ['sesion-a', MotivoDeCierreDeSesion.REPLACED],
          ['sesion-b', MotivoDeCierreDeSesion.PASSWORD_CHANGED],
        ]),
      );
      const service = armar(
        espacio([reemplazada, abierta]),
        espacio([cerrada, sinSesion]),
        espacio([otraDeLaMisma]),
      );

      expect(await service.revisarSesiones()).toBe(3);

      expect(control.cerradasEnLaBase).toHaveBeenCalledTimes(1);
      expect(
        [...(control.cerradasEnLaBase.mock.calls as string[][][])[0][0]].sort(),
      ).toEqual(['sesion-a', 'sesion-b', 'sesion-c']);
      for (const s of [reemplazada, otraDeLaMisma]) {
        expect(s.emit).toHaveBeenCalledWith('session:replaced', {
          code: 'SESSION_REPLACED',
          message: expect.any(String) as string,
        });
        expect(s.disconnect).toHaveBeenCalled();
      }
      expect(cerrada.emit).toHaveBeenCalledWith('session:closed', {
        code: 'SESSION_CLOSED',
        message: expect.any(String) as string,
      });
      expect(cerrada.disconnect).toHaveBeenCalled();
      for (const s of [abierta, sinSesion]) {
        expect(s.disconnect).not.toHaveBeenCalled();
      }
    });

    it('sin conexiones con sesión no consulta la base', async () => {
      const service = armar(espacio([socket(null)]), espacio([]), espacio([]));
      expect(await service.revisarSesiones()).toBe(0);
      expect(control.cerradasEnLaBase).not.toHaveBeenCalled();
    });

    it('con la base caída no corta nada ni rompe: se reintenta en la próxima vuelta', async () => {
      const s = socket(AHORA + 60_000, 'sesion-a');
      control.cerradasEnLaBase.mockRejectedValue(new Error('base caída'));
      const service = armar(espacio([s]), espacio([]), espacio([]));
      await expect(service.revisarSesiones()).resolves.toBe(0);
      expect(s.disconnect).not.toHaveBeenCalled();
    });
  });

  it('al revocar el acceso corta la sala del usuario en los tres namespaces', () => {
    const espacios = [espacio([]), espacio([]), espacio([])] as const;
    const service = armar(...espacios);

    service.revocar(new AccesoRevocadoEvent('u-1', 'bloqueo'));

    for (const e of espacios) {
      expect(e.to).toHaveBeenCalledWith('usuario:u-1');
      expect(e.in).toHaveBeenCalledWith('usuario:u-1');
      expect(e.sala.emit).toHaveBeenCalledWith('server:access-revoked', {
        motivo: 'bloqueo',
      });
      expect(e.sala.disconnectSockets).toHaveBeenCalled();
    }
  });

  it('al suspender la empresa corta su personal: admins:<id> en el panel y empresa:<id> en choferes, con el código', () => {
    const [panel, clientes, choferes] = [espacio([]), espacio([]), espacio([])];
    const service = armar(panel, clientes, choferes);

    service.cortarEmpresa(new EmpresaSuspendidaEvent('d-1'));

    expect(clientes.to).not.toHaveBeenCalled();
    expect(clientes.in).not.toHaveBeenCalled();
    for (const [e, sala] of [
      [panel, 'admins:d-1'],
      [choferes, 'empresa:d-1'],
    ] as const) {
      expect(e.to).toHaveBeenCalledWith(sala);
      expect(e.in).toHaveBeenCalledWith(sala);
      expect(e.sala.emit).toHaveBeenCalledWith(
        'server:access-revoked',
        expect.objectContaining({
          motivo: 'empresa-suspendida',
          code: 'COMPANY_SUSPENDED',
        }),
      );
      expect(e.sala.disconnectSockets).toHaveBeenCalled();
    }
  });
});
