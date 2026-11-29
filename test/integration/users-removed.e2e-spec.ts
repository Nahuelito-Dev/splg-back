import request from 'supertest';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { RoleType } from '../../src/common/constants/role-type.enum';
import { TestEnv, createTestApp } from './setup/test-env';
import {
  cabecerasDe_,
  sembrarEscenario,
  sembrarPersona,
  type Escenario,
} from './matriz-http/matriz';

/** Contrato v3 del panel para bajas de choferes y administradores. */
describe('GET /v3/users/removed (e2e)', () => {
  let env: TestEnv;
  let ds: DataSource;
  let e: Escenario;
  let choferB: { userId: string; email: string; phone: string };

  beforeAll(async () => {
    env = await createTestApp();
    ds = env.app.get(DataSource);
    e = await sembrarEscenario(env.app);
    choferB = await sembrarPersona(
      env.app,
      'delivery',
      'chofer-baja-b',
      e.distB.id,
    );
    await request(env.app.getHttpServer())
      .delete(`/users/${e.choferA.userId}`)
      .set(e.actores.adminA)
      .expect(200);
    await request(env.app.getHttpServer())
      .delete(`/users/${choferB.userId}`)
      .set(e.actores.adminB)
      .expect(200);
  }, 240000);

  afterAll(async () => {
    await env?.cleanup();
  });

  const listar = (query = '', headers = e.actores.adminA) =>
    request(env.app.getHttpServer())
      .get(`/v3/users/removed${query}`)
      .set(headers);

  it('200: muestra la baja propia, no la de otra empresa ni clientes; al restaurarla desaparece', async () => {
    const response = await listar('?role=delivery&limit=100').expect(200);
    const body = response.body as {
      items: Array<{
        id: string;
        role: string;
        removedAt: string;
        canRestore: boolean;
      }>;
      total: number;
      page: number;
      limit: number;
    };
    expect(body).toMatchObject({ total: 1, page: 1, limit: 100 });
    expect(body.items).toEqual([
      expect.objectContaining({
        id: e.choferA.userId,
        role: RoleType.DELIVERY,
        canRestore: true,
      }),
    ]);
    expect(JSON.stringify(body)).not.toContain(choferB.userId);
    expect(JSON.stringify(body)).not.toContain(e.clienteA.userId);
    expect(body.items[0].removedAt).toEqual(expect.any(String));

    await request(env.app.getHttpServer())
      .post(`/v3/users/${e.choferA.userId}/restore`)
      .set(e.actores.adminA)
      .expect(200);
    await listar('?role=delivery').expect({
      items: [],
      total: 0,
      page: 1,
      limit: 20,
    });
  });

  it('400: valida role, limit y búsqueda', async () => {
    await listar('?role=customer').expect(400);
    await listar('?limit=101').expect(400);
    await listar(`?search=${'x'.repeat(121)}`).expect(400);
  });

  it('401: exige token', async () => {
    await listar('', {}).expect(401);
  });

  it('403: cliente no entra y un rol de personal sin permiso no ve administradores', async () => {
    await listar(
      '',
      cabecerasDe_(e.clienteA.email, 'customer-app', e.distA.slug),
    ).expect(403);
    const roleId = randomUUID();
    await ds.query(
      `INSERT INTO staff_role (staff_role_id, distributor_id, name, permissions, is_system)
       VALUES ($1, $2, 'Sólo personal bajas', '["personal.gestionar"]', false)`,
      [roleId, e.distA.id],
    );
    await ds.query(`UPDATE admin SET staff_role_id = $1 WHERE user_id = $2`, [
      roleId,
      e.adminA2.userId,
    ]);
    await listar('?role=admin', {
      ...cabecerasDe_(e.adminA2.email, 'panel-app'),
    }).expect(403);
  });
});
