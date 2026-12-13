import {
  GoneException,
  HttpException,
  HttpStatus,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { SesionAuditService } from '../audit/data/sesion-audit.service';
import { AuthController } from './auth.controller';
import { AuthService, MENSAJE_CREDENCIALES } from './auth.service';
import { LoginDto, SesionIniciadaDto } from './dto';

describe('AuthController: auditoría de ingresos', () => {
  let authService: { login: jest.Mock };
  let registrarIngreso: jest.Mock;
  let controller: AuthController;
  const dto = { email: 'a@b.com', password: 'secreta' } as LoginDto;
  const req = {
    ip: '10.0.0.1',
    headers: { 'x-client-source': 'dashboard' },
  } as unknown as Request;
  const sesion = { accessToken: 'tok' } as SesionIniciadaDto;

  beforeEach(() => {
    authService = {
      login: jest.fn().mockResolvedValue(sesion),
    };
    registrarIngreso = jest.fn().mockResolvedValue(undefined);
    controller = new AuthController(
      authService as unknown as AuthService,
      { registrarIngreso } as unknown as SesionAuditService,
    );
  });

  it('un login correcto asienta el ingreso con ip y origen', async () => {
    await controller.login(dto, req);
    expect(registrarIngreso).toHaveBeenCalledWith({
      ok: true,
      email: 'a@b.com',
      canal: 'app',
      origen: 'dashboard',
      ip: '10.0.0.1',
    });
  });

  it('un login fallido asienta el intento y vuelve a tirar el error', async () => {
    authService.login.mockRejectedValue(
      new UnauthorizedException(MENSAJE_CREDENCIALES),
    );
    await expect(controller.login(dto, req)).rejects.toThrow(
      UnauthorizedException,
    );
    expect(registrarIngreso).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: false,
        motivo: 'credenciales incorrectas',
      }),
    );
    expect(JSON.stringify(registrarIngreso.mock.calls)).not.toContain(
      'secreta',
    );
  });

  it('los demasiados intentos quedan con su motivo', async () => {
    authService.login.mockRejectedValue(
      new HttpException('x', HttpStatus.TOO_MANY_REQUESTS),
    );
    await expect(controller.login(dto, req)).rejects.toThrow(HttpException);
    expect(registrarIngreso).toHaveBeenCalledWith(
      expect.objectContaining({ motivo: 'demasiados intentos' }),
    );
  });

  it('POST /auth/login/dashboard está retirada: 410 con su code y sin tocar Firebase', () => {
    let error: unknown;
    try {
      controller.dashboardLogin();
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(GoneException);
    expect((error as GoneException).getStatus()).toBe(410);
    expect((error as GoneException).getResponse()).toMatchObject({
      statusCode: 410,
      code: 'USE_V3_AUTH_SESSION',
    });
    expect(authService.login).not.toHaveBeenCalled();
    expect(registrarIngreso).not.toHaveBeenCalled();
  });
});
