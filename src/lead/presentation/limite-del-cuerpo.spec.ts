import type { Server } from 'http';
import type { INestApplication } from '@nestjs/common';
import { Body, Controller, Post, Req } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import request from 'supertest';
import {
  limiteDelCuerpoDeLeads,
  TOPE_DEL_CUERPO_BYTES,
} from './limite-del-cuerpo';

@Controller()
class EcoController {
  @Post('v3/public/leads')
  leads(
    @Req() req: Request & { rawBody?: Buffer },
    @Body() cuerpo: Record<string, unknown>,
  ) {
    return { bytes: req.rawBody?.length ?? 0, cuerpo };
  }

  @Post('v3/otra/ruta')
  otra(@Body() cuerpo: Record<string, unknown>) {
    return { cuerpo };
  }
}

describe('límite del cuerpo del alta pública de leads', () => {
  let app: INestApplication<Server>;

  beforeAll(async () => {
    const modulo = await Test.createTestingModule({
      controllers: [EcoController],
    }).compile();
    app = modulo.createNestApplication<INestApplication<Server>>({
      rawBody: true,
    });
    app.use(limiteDelCuerpoDeLeads());
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app.close();
  });

  it('un cuerpo dentro del tope pasa y conserva el cuerpo crudo exacto', async () => {
    const texto = '{ "contactName" :  "Laura" }';
    const r = await request(app.getHttpServer())
      .post('/v3/public/leads')
      .set('Content-Type', 'application/json')
      .send(texto);
    expect(r.status).toBe(201);
    expect(r.body).toEqual({
      bytes: Buffer.byteLength(texto),
      cuerpo: { contactName: 'Laura' },
    });
  });

  it('un cuerpo de más de 32 KB responde 413 con su code, sin llegar al controller', async () => {
    const r = await request(app.getHttpServer())
      .post('/v3/public/leads')
      .set('Content-Type', 'application/json')
      .send(
        JSON.stringify({ message: 'a'.repeat(TOPE_DEL_CUERPO_BYTES + 10) }),
      );
    expect(r.status).toBe(413);
    expect(r.body).toMatchObject({
      statusCode: 413,
      code: 'LEAD_PAYLOAD_TOO_LARGE',
    });
  });

  it('el tope no alcanza a las otras rutas', async () => {
    const r = await request(app.getHttpServer())
      .post('/v3/otra/ruta')
      .set('Content-Type', 'application/json')
      .send(
        JSON.stringify({ message: 'a'.repeat(TOPE_DEL_CUERPO_BYTES + 10) }),
      );
    expect(r.status).toBe(201);
  });
});
