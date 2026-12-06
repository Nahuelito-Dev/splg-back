import {
  ConflictException,
  INestApplication,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnauthorizedException,
  VERSION_NEUTRAL,
  VersioningType,
} from '@nestjs/common';
import { llamada } from '../testing/llamadas';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { Server } from 'http';
import request from 'supertest';
import { conCodigo } from '../../common/errors/con-codigo';
import { GlobalExceptionFilter } from '../../common/filters/global-exception.filter';
import { LeadIntakeService } from '../application/lead-intake.service';
import { firmarIngesta } from '../domain/firma-de-ingesta';
import { LeadPublicController } from './lead-public.controller';

const CLAVE = '5c0d9b8e-6a3e-4d6c-9a0e-2f7b6a1d9c11';
const SECRETO = 'secreto-de-prueba-de-16-o-mas';

describe('Alta pública de leads: HTTP (v3)', () => {
  let app: INestApplication<Server>;
  const alta = { ingestar: jest.fn() };

  beforeAll(async () => {
    const modulo = await Test.createTestingModule({
      controllers: [LeadPublicController],
      providers: [{ provide: LeadIntakeService, useValue: alta }],
    }).compile();
    app = modulo.createNestApplication<INestApplication<Server>>({
      rawBody: true,
    });
    app.setGlobalPrefix('api');
    app.enableVersioning({
      type: VersioningType.URI,
      defaultVersion: [VERSION_NEUTRAL, '1'],
    });
    app.useGlobalFilters(new GlobalExceptionFilter(app.getHttpAdapter()));
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    alta.ingestar
      .mockReset()
      .mockResolvedValue({ leadId: 'l1', created: true });
  });

  const enviar = (cuerpo: object) => {
    const texto = JSON.stringify(cuerpo);
    const marca = String(Math.floor(Date.now() / 1000));
    return request(app.getHttpServer())
      .post('/api/v3/public/leads')
      .set('Content-Type', 'application/json')
      .set('X-Lead-Timestamp', marca)
      .set(
        'X-Lead-Signature',
        `sha256=${firmarIngesta(SECRETO, marca, '203.0.113.9', Buffer.from(texto))}`,
      )
      .set('X-Lead-Client-Ip', '203.0.113.9')
      .set('Idempotency-Key', CLAVE)
      .send(texto);
  };

  it('pasa al servicio el cuerpo crudo exacto y las tres cabeceras', async () => {
    const r = await enviar({ contactName: 'Laura', campoNuevo: 1 });
    expect(r.status).toBe(201);
    expect(r.body).toEqual({ leadId: 'l1', created: true });
    const arg = llamada(alta.ingestar, 0)[0] as {
      cuerpoCrudo: Buffer;
      cuerpo: object;
      firma: string;
      marcaDeTiempo: string;
      idempotencyKey: string;
      ipDelVisitante: string;
    };
    expect(arg.cuerpoCrudo.toString()).toBe(
      '{"contactName":"Laura","campoNuevo":1}',
    );
    expect(arg.cuerpo).toEqual({ contactName: 'Laura', campoNuevo: 1 });
    expect(arg.firma).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(arg.idempotencyKey).toBe(CLAVE);
    expect(arg.ipDelVisitante).toBe('203.0.113.9');
  });

  it('un lead sumado a uno abierto responde 200', async () => {
    alta.ingestar.mockResolvedValue({ leadId: 'l1', created: false });
    const r = await enviar({ contactName: 'Laura' });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ leadId: 'l1', created: false });
  });

  it.each([
    [401, UnauthorizedException, 'LEAD_SIGNATURE_INVALID'],
    [409, ConflictException, 'IDEMPOTENCY_KEY_REUSED'],
    [413, PayloadTooLargeException, 'LEAD_PAYLOAD_TOO_LARGE'],
    [503, ServiceUnavailableException, 'LEADS_INGEST_NOT_CONFIGURED'],
  ])('un %i del servicio llega con su code %s', async (estado, Clase, code) => {
    alta.ingestar.mockRejectedValue(
      conCodigo(Clase as never, estado, 'Texto', code),
    );
    const r = await enviar({ contactName: 'Laura' });
    expect(r.status).toBe(estado);
    expect(r.body).toMatchObject({ code });
  });

  it('la ruta es pública en el método: el guard de sesión sólo mira el handler', () => {
    const manejador: unknown = Object.getOwnPropertyDescriptor(
      LeadPublicController.prototype,
      'crear',
    )?.value;
    expect(
      new Reflector().get<boolean>('isPublic', manejador as () => void),
    ).toBe(true);
  });

  it('no existe en la v1 ni en la v2', async () => {
    for (const v of ['v1', 'v2']) {
      const r = await request(app.getHttpServer())
        .post(`/api/${v}/public/leads`)
        .send({});
      expect(r.status).toBe(404);
    }
  });
});
