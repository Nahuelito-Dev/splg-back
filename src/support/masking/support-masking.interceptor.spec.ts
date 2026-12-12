import {
  ClassSerializerInterceptor,
  Controller,
  Get,
  type INestApplication,
} from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { Exclude } from 'class-transformer';
import type { NextFunction, Request, Response } from 'express';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SupportMaskingInterceptor } from './support-masking.interceptor';

class Cliente {
  full_name = 'Ana';
  phone_number = '3764123456';
  bankCbu = '0000003100010000000001';
  @Exclude() interno = 'no sale';
}

@Controller('clientes')
class ClientesController {
  @Get() listar() {
    return { items: [new Cliente()] };
  }
}

describe('SupportMaskingInterceptor', () => {
  let app: INestApplication;
  let base: string;
  let scope: string[] | null;

  beforeAll(async () => {
    const modulo = await Test.createTestingModule({
      controllers: [ClientesController],
      providers: [
        { provide: APP_INTERCEPTOR, useClass: SupportMaskingInterceptor },
        { provide: APP_INTERCEPTOR, useClass: ClassSerializerInterceptor },
      ],
    }).compile();
    app = modulo.createNestApplication();
    app.use((req: Request, _res: Response, next: NextFunction) => {
      if (scope)
        req.supportSession = {
          id: 's1',
          distributorId: 'd1',
          scope,
          expiresAt: new Date(),
        };
      next();
    });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });
  afterAll(() => app.close());

  const pedir = async (alcance: string[] | null): Promise<unknown> => {
    scope = alcance;
    return (await fetch(`${base}/clientes`)).json();
  };

  it('sin sesión de soporte la respuesta no cambia', async () => {
    expect(await pedir(null)).toEqual({
      items: [
        {
          full_name: 'Ana',
          phone_number: '3764123456',
          bankCbu: '0000003100010000000001',
        },
      ],
    });
  });

  it('sin `personal_data` oculta lo personal, ya serializado', async () => {
    expect(await pedir([])).toEqual({
      items: [
        { full_name: 'Ana', phone_number: '****56', bankCbu: '****0001' },
      ],
    });
  });

  it('con `personal_data` sigue oculto lo bancario', async () => {
    expect(await pedir(['personal_data'])).toEqual({
      items: [
        { full_name: 'Ana', phone_number: '3764123456', bankCbu: '****0001' },
      ],
    });
  });

  it('en la aplicación va registrado antes que el serializador', () => {
    // Se lee el fuente: importar `AppModule` exige las variables de entorno.
    const fuente = readFileSync(join(__dirname, '../../app.module.ts'), 'utf8');
    const orden = [
      ...fuente.matchAll(/provide:\s*APP_INTERCEPTOR,\s*useClass:\s*(\w+)/g),
    ].map(([, clase]) => clase);
    const propio = orden.indexOf(SupportMaskingInterceptor.name);
    expect(propio).toBeGreaterThanOrEqual(0);
    expect(propio).toBeLessThan(orden.indexOf(ClassSerializerInterceptor.name));
  });
});
