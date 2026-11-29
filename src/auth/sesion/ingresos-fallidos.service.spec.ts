import type { SesionAuditService } from '../../audit/data/sesion-audit.service';
import type { RedisService } from '../../redis/redis.service';
import { RequestSource } from '../enum/request-source.enum';
import {
  IngresosFallidosService,
  MAX_POR_IP_EN_LA_VENTANA,
  VENTANA_POR_CUENTA_MS,
} from './ingresos-fallidos.service';

describe('IngresosFallidosService', () => {
  let registrarIngreso: jest.Mock;
  let setIfAbsentMs: jest.Mock;
  let incrWithExpire: jest.Mock;
  let servicio: IngresosFallidosService;

  const rechazo = {
    email: 'Ana@Splg.com',
    code: 'ACCOUNT_BLOCKED',
    origen: RequestSource.CUSTOMER_APP,
    ip: '10.0.0.9',
  };

  beforeEach(() => {
    registrarIngreso = jest.fn().mockResolvedValue(undefined);
    setIfAbsentMs = jest.fn().mockResolvedValue(true);
    incrWithExpire = jest.fn().mockResolvedValue(1);
    servicio = new IngresosFallidosService(
      { registrarIngreso } as unknown as SesionAuditService,
      { setIfAbsentMs, incrWithExpire } as unknown as RedisService,
    );
  });

  it('asienta un Ingreso fallido con el code como motivo y sin nada sensible', async () => {
    await servicio.registrar(rechazo);
    expect(registrarIngreso).toHaveBeenCalledWith({
      ok: false,
      email: 'Ana@Splg.com',
      canal: 'app',
      origen: 'customer-app',
      ip: '10.0.0.9',
      motivo: 'ACCOUNT_BLOCKED',
    });
  });

  it('el panel es el canal panel', async () => {
    await servicio.registrar({ ...rechazo, origen: RequestSource.ADMIN_PANEL });
    expect(registrarIngreso).toHaveBeenCalledWith(
      expect.objectContaining({ canal: 'panel' }),
    );
  });

  it('tope por cuenta y motivo: la marca es por correo normalizado y code, con la ventana de 10 minutos', async () => {
    await servicio.registrar(rechazo);
    expect(setIfAbsentMs).toHaveBeenCalledWith(
      'ingreso-fallido:cuenta:ana@splg.com:ACCOUNT_BLOCKED',
      VENTANA_POR_CUENTA_MS,
    );
  });

  it('el segundo intento de la misma cuenta y motivo dentro de la ventana no se asienta', async () => {
    setIfAbsentMs.mockResolvedValue(false);
    await servicio.registrar(rechazo);
    expect(registrarIngreso).not.toHaveBeenCalled();
  });

  it('tope por IP: pasado el máximo de la hora no se asienta', async () => {
    incrWithExpire.mockResolvedValue(MAX_POR_IP_EN_LA_VENTANA + 1);
    await servicio.registrar(rechazo);
    expect(registrarIngreso).not.toHaveBeenCalled();
  });

  it('justo en el máximo de la IP todavía se asienta', async () => {
    incrWithExpire.mockResolvedValue(MAX_POR_IP_EN_LA_VENTANA);
    await servicio.registrar(rechazo);
    expect(registrarIngreso).toHaveBeenCalledTimes(1);
  });

  it('sin IP sólo rige el tope por cuenta', async () => {
    await servicio.registrar({ ...rechazo, ip: null });
    expect(incrWithExpire).not.toHaveBeenCalled();
    expect(registrarIngreso).toHaveBeenCalledTimes(1);
  });

  it('si Redis falla no asienta y no rompe el rechazo', async () => {
    setIfAbsentMs.mockRejectedValue(new Error('redis caído'));
    await expect(servicio.registrar(rechazo)).resolves.toBeUndefined();
    expect(registrarIngreso).not.toHaveBeenCalled();
  });

  it('si la auditoría falla no rompe el rechazo', async () => {
    registrarIngreso.mockRejectedValue(new Error('base caída'));
    await expect(servicio.registrar(rechazo)).resolves.toBeUndefined();
  });
});
