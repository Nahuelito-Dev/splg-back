import {
  VERSION_NEUTRAL,
  VersioningType,
  type INestApplication,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  ThrottlerModule,
  ThrottlerStorage,
  ThrottlerStorageService,
} from '@nestjs/throttler';
import type { Server } from 'http';
import request from 'supertest';
import { GlobalExceptionFilter } from '../common/filters/global-exception.filter';
import { AppThrottlerGuard } from '../common/guards/app-throttler.guard';
import { crearValidationPipe } from '../common/validation/validation-pipe';
import { User } from '../users/entities/user.entity';
import { ConsentimientoService } from './consentimiento/consentimiento.service';
import { RegistroV3Controller } from './registro-v3.controller';
import { RegistroController } from './registro.controller';
import { ConsentimientoDelAlta, RegistroService } from './registro.service';

/**
 * Matriz HTTP del alta pública con consentimiento: `POST /v3/auth/registro`
 * (obligatorio), `POST /auth/registro` y `POST /users/customer-registration`
 * (opcional). El `RegistroService` es un doble que aplica la misma regla de
 * consentimiento (la real) y guarda lo que recibe; el resto es la pila HTTP de
 * verdad: validación, filtro de excepciones, versionado y cupo.
 */
const CUERPO = {
  email: 'ana@splg-test.com',
  password: 'Ejemplo2026x',
  full_name: 'Ana Pérez',
  phone_number: '+5493764000000',
};
const CONSENTIMIENTO = {
  acceptedTerms: true,
  termsVersion: '2026-11-17',
  acceptedPrivacy: true,
  privacyVersion: '2026-11-17',
};

let app: INestApplication<Server>;
let altas: ConsentimientoDelAlta[];
const registrar = jest.fn();

const consentimientos = new ConsentimientoService({
  get: () => ({ termsVersion: '2026-11-17', privacyVersion: '2026-11-17' }),
} as unknown as ConfigService);

beforeAll(async () => {
  registrar.mockImplementation(
    (
      _datos: unknown,
      _solicitante: unknown,
      _ctx: unknown,
      consentimiento: ConsentimientoDelAlta | null,
    ) => {
      if (consentimiento) {
        consentimientos.resolver(consentimiento.pedido, consentimiento.exigido);
        altas.push(consentimiento);
      }
      return Promise.resolve({
        userId: 'u1',
        email: CUERPO.email,
        fullName: CUERPO.full_name,
        createdAt: new Date(),
      } as User);
    },
  );
  const modulo = await Test.createTestingModule({
    imports: [
      ThrottlerModule.forRoot({ throttlers: [{ ttl: 60_000, limit: 1000 }] }),
    ],
    controllers: [RegistroController, RegistroV3Controller],
    providers: [
      { provide: ConsentimientoService, useValue: consentimientos },
      { provide: RegistroService, useValue: { registrar } },
      Reflector,
      { provide: APP_GUARD, useClass: AppThrottlerGuard },
    ],
  }).compile();
  app = modulo.createNestApplication<INestApplication<Server>>({
    logger: false,
  });
  app.setGlobalPrefix('api');
  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: [VERSION_NEUTRAL, '1'],
  });
  app.useGlobalFilters(new GlobalExceptionFilter(app.getHttpAdapter()));
  app.useGlobalPipes(crearValidationPipe());
  await app.listen(0, '127.0.0.1');
});

afterAll(async () => {
  await app.close();
});

beforeEach(() => {
  altas = [];
  registrar.mockClear();
  app.get<ThrottlerStorageService>(ThrottlerStorage).storage.clear();
});

const v3 = (body: object) =>
  request(app.getHttpServer())
    .post('/api/v3/auth/registro')
    .set('User-Agent', 'jest-agent')
    .send(body);

describe('POST /v3/auth/registro', () => {
  it('201: crea el cliente con el consentimiento, la IP y el agente', async () => {
    const res = await v3({ ...CUERPO, ...CONSENTIMIENTO }).expect(201);

    expect(res.body).toMatchObject({ email: CUERPO.email });
    expect(altas).toHaveLength(1);
    expect(altas[0]).toMatchObject({
      exigido: true,
      userAgent: 'jest-agent',
      pedido: CONSENTIMIENTO,
    });
    expect(altas[0].ip).toEqual(expect.any(String));
  });

  it.each([
    ['sin consentimiento', {}, 'TERMS_NOT_ACCEPTED'],
    [
      'términos en false',
      { ...CONSENTIMIENTO, acceptedTerms: false },
      'TERMS_NOT_ACCEPTED',
    ],
    [
      'privacidad sin mandar',
      { ...CONSENTIMIENTO, acceptedPrivacy: undefined },
      'PRIVACY_NOT_ACCEPTED',
    ],
  ])('400 con code: %s', async (_caso, extra, code) => {
    const res = await v3({ ...CUERPO, ...extra }).expect(400);
    expect(res.body).toMatchObject({ code });
  });

  it('400 genérico si un campo no es lo que dice el tipo o sobra uno', async () => {
    await v3({ ...CUERPO, ...CONSENTIMIENTO, acceptedTerms: 'si' }).expect(400);
    await v3({ ...CUERPO, ...CONSENTIMIENTO, rol: 'admin' }).expect(400);
    await v3({ ...CUERPO, ...CONSENTIMIENTO, email: 'no-es-un-correo' }).expect(
      400,
    );
  });

  it.each([
    [{ termsVersion: '2020-01-01' }, 'TERMS_VERSION_OUTDATED'],
    [{ privacyVersion: '2027-01-01' }, 'PRIVACY_VERSION_OUTDATED'],
    [{ termsVersion: undefined }, 'TERMS_VERSION_OUTDATED'],
  ])('409 con code si la versión no es la vigente: %j', async (extra, code) => {
    const res = await v3({ ...CUERPO, ...CONSENTIMIENTO, ...extra }).expect(
      409,
    );
    expect(res.body).toMatchObject({ code, currentVersion: '2026-11-17' });
  });

  it('429 al pasar el cupo de 10 altas por minuto', async () => {
    for (let i = 0; i < 10; i++) {
      await v3({ ...CUERPO, ...CONSENTIMIENTO }).expect(201);
    }
    await v3({ ...CUERPO, ...CONSENTIMIENTO }).expect(429);
  });
});

describe('GET /v3/auth/legal-versions', () => {
  it('200 pública, sin token: las versiones vigentes', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v3/auth/legal-versions')
      .expect(200);
    expect(res.body).toEqual({
      termsVersion: '2026-11-17',
      privacyVersion: '2026-11-17',
    });
  });

  it('429 al pasar el cupo de 60 consultas por minuto', async () => {
    for (let i = 0; i < 60; i++) {
      await request(app.getHttpServer())
        .get('/api/v3/auth/legal-versions')
        .expect(200);
    }
    await request(app.getHttpServer())
      .get('/api/v3/auth/legal-versions')
      .expect(429);
  });
});

describe.each(['/api/auth/registro', '/api/users/customer-registration'])(
  'POST %s (consentimiento opcional)',
  (ruta) => {
    const post = (body: object) =>
      request(app.getHttpServer()).post(ruta).send(body);

    it('201 sin consentimiento: mismo contrato de siempre', async () => {
      await post(CUERPO).expect(201);
      expect(altas).toHaveLength(1);
      expect(altas[0].exigido).toBe(false);
      expect(altas[0].pedido.acceptedTerms).toBeUndefined();
    });

    it('201 con consentimiento: lo recibe el alta', async () => {
      await post({ ...CUERPO, ...CONSENTIMIENTO }).expect(201);
      expect(altas[0].pedido).toEqual(CONSENTIMIENTO);
    });

    it('409 con code si manda una versión que no es la vigente', async () => {
      const res = await post({
        ...CUERPO,
        ...CONSENTIMIENTO,
        termsVersion: '2020-01-01',
      }).expect(409);
      expect(res.body).toMatchObject({ code: 'TERMS_VERSION_OUTDATED' });
    });

    it('400 con code si dice que no acepta', async () => {
      const res = await post({ ...CUERPO, acceptedPrivacy: false }).expect(400);
      expect(res.body).toMatchObject({ code: 'PRIVACY_NOT_ACCEPTED' });
    });
  },
);
