import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AccesoDeLaEmpresa } from './acceso-de-la-empresa.service';
import { EstadoDeLaEmpresaGuard } from './estado-de-la-empresa.guard';

/** Lo que el guard decide sin HTTP de por medio (el resto, en el `.http.spec`). */
describe('EstadoDeLaEmpresaGuard', () => {
  const acceso = { vigente: jest.fn() };
  const guard = new EstadoDeLaEmpresaGuard(
    new Reflector(),
    acceso as unknown as AccesoDeLaEmpresa,
  );
  const handler = () => undefined;
  class Clase {}

  const contexto = (tipo: string, req: object = {}): ExecutionContext =>
    ({
      getType: () => tipo,
      getHandler: () => handler,
      getClass: () => Clase,
      switchToHttp: () => ({ getRequest: () => req }),
    }) as unknown as ExecutionContext;

  beforeEach(() => acceso.vigente.mockReset());

  it('fuera de HTTP y GraphQL (sockets) no decide: el handshake ya lo controla', async () => {
    await expect(guard.canActivate(contexto('ws'))).resolves.toBe(true);
    expect(acceso.vigente).not.toHaveBeenCalled();
  });

  it.each([['full'], ['warning'], ['restricted']])(
    'nivel %s: pasa (sólo `blocked` corta)',
    async (nivel) => {
      acceso.vigente.mockResolvedValue({ nivel });
      await expect(
        guard.canActivate(contexto('http', { distributorId: 'd1' })),
      ).resolves.toBe(true);
      expect(acceso.vigente).toHaveBeenCalledWith('d1');
    },
  );

  it('blocked: 403 COMPANY_SUSPENDED', async () => {
    acceso.vigente.mockResolvedValue({ nivel: 'blocked' });
    await expect(
      guard.canActivate(contexto('http', { distributorId: 'd1' })),
    ).rejects.toMatchObject({
      response: { statusCode: 403, code: 'COMPANY_SUSPENDED' },
    });
  });

  it('una falla de la base no se traga: se propaga', async () => {
    acceso.vigente.mockRejectedValue(new Error('base caída'));
    await expect(
      guard.canActivate(contexto('http', { distributorId: 'd1' })),
    ).rejects.toThrow('base caída');
  });
});
