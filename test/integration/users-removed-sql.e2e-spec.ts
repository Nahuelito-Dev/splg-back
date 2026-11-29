import { randomUUID } from 'crypto';
import { DataSource, QueryRunner } from 'typeorm';
import dataSource from '../../src/data-source';
import { UsersService } from '../../src/users/users.service';
import { RoleType } from '../../src/common/constants/role-type.enum';

/**
 * El SQL de `UsersService.findRemoved` contra Postgres de verdad (el mock de
 * `dataSource.query` no lo parsea). Todo corre dentro de una transacción que
 * termina en ROLLBACK: no deja datos. Usa la base del `.env` (`DB_*`); sin
 * ella, se saltea.
 */
const hayBase = !!process.env.DB_HOST && !!process.env.DB_NAME;
const describeConBase = hayBase ? describe : describe.skip;

describeConBase('UsersService.findRemoved: el SQL real', () => {
  let ds: DataSource;
  let qr: QueryRunner;
  let service: UsersService;
  const sufijo = randomUUID().slice(0, 8);
  const id = () => randomUUID();
  const A = id();
  const B = id();
  const rolId: Record<string, string> = {};

  const insertarUsuario = async (
    rol: 'delivery' | 'admin',
    nombre: string,
    opciones: { email?: string; phone?: string; baja?: boolean } = {},
  ): Promise<string> => {
    const userId = id();
    await qr.query(
      `INSERT INTO "user" (user_id, full_name, email, phone_number, role_id, "deletedAt")
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        userId,
        nombre,
        opciones.email ?? `${nombre}-${sufijo}@splg-test.com`,
        opciones.phone ?? null,
        rolId[rol],
        opciones.baja === false ? null : new Date('2026-11-20T10:00:00Z'),
      ],
    );
    return userId;
  };
  const perfilChofer = (userId: string, distributorId: string) =>
    qr.query(
      `INSERT INTO delivery (user_id, distributor_id, "deletedAt")
       VALUES ($1, $2, now())`,
      [userId, distributorId],
    );
  const perfilAdmin = (userId: string, distributorId: string) =>
    qr.query(`INSERT INTO admin (user_id, distributor_id) VALUES ($1, $2)`, [
      userId,
      distributorId,
    ]);
  const listar = async (distributorId: string, role?: RoleType) => {
    const page = await service.findRemoved(
      { limit: 100, ...(role ? { role: role as never } : {}) },
      distributorId,
    );
    return page;
  };

  beforeAll(async () => {
    ds = await dataSource.initialize();
    qr = ds.createQueryRunner();
    await qr.connect();
    await qr.startTransaction();
    service = Object.create(UsersService.prototype) as UsersService;
    (service as unknown as { dataSource: unknown }).dataSource = {
      query: (sql: string, params?: unknown[]) => qr.query(sql, params),
    };
    for (const fila of (await qr.query(
      `SELECT role_id, type FROM role WHERE type IN ('delivery','admin')`,
    )) as Array<{ role_id: string; type: string }>) {
      rolId[fila.type] = fila.role_id;
    }
    for (const [d, tope] of [
      [A, 0],
      [B, 5],
    ] as const) {
      await qr.query(
        `INSERT INTO distributor (distributor_id, name, slug) VALUES ($1, $2, $3)`,
        [
          d,
          `Empresa ${sufijo} ${d.slice(0, 4)}`,
          `e-${sufijo}-${d.slice(0, 4)}`,
        ],
      );
      await qr.query(
        `INSERT INTO distributor_subscription (distributor_id, plan_code, plan_snapshot)
         VALUES ($1, 'test', $2::jsonb)
         ON CONFLICT (distributor_id) DO UPDATE SET plan_snapshot = EXCLUDED.plan_snapshot`,
        [
          d,
          JSON.stringify({
            limits: {
              maxAdmins: tope,
              maxDrivers: tope,
              maxOrdersMonth: null,
              documentReadingUsdMonth: null,
            },
            modules: [],
            version: 1,
            currency: 'ARS',
            monthlyPrice: '0.00',
          }),
        ],
      );
    }
  });

  afterAll(async () => {
    if (qr) {
      await qr.rollbackTransaction();
      await qr.release();
    }
    if (ds?.isInitialized) await ds.destroy();
  });

  it('un chofer de B con un perfil de admin colgado de A aparece sólo en B, con el plan de B', async () => {
    const x = await insertarUsuario('delivery', 'chofer-colgado');
    await perfilChofer(x, B);
    await perfilAdmin(x, A);
    const enA = await listar(A);
    const enB = await listar(B);
    expect(enA.items.map((i) => i.id)).not.toContain(x);
    expect(enA.total).toBe(enA.items.length);
    expect(enB.items.filter((i) => i.id === x)).toHaveLength(1);
    expect(enB.items.find((i) => i.id === x)).toMatchObject({
      role: 'delivery',
      planHasCapacity: true,
    });
  });

  it('un admin de B con un perfil de chofer colgado de A aparece sólo en B, con el plan de B', async () => {
    const y = await insertarUsuario('admin', 'admin-colgado');
    await perfilAdmin(y, B);
    await perfilChofer(y, A);
    const enA = await listar(A);
    const enB = await listar(B);
    expect(enA.items.map((i) => i.id)).not.toContain(y);
    expect(enB.items.find((i) => i.id === y)).toMatchObject({
      role: 'admin',
      planHasCapacity: true,
    });
  });

  it('el tope del plan sale de la empresa del perfil que corresponde al rol', async () => {
    const z = await insertarUsuario('delivery', 'chofer-en-a');
    await perfilChofer(z, A);
    const enA = await listar(A, RoleType.DELIVERY);
    expect(enA.items.find((i) => i.id === z)).toMatchObject({
      planHasCapacity: false,
    });
  });

  // El conflicto de contacto (USER_RESTORE_CONFLICT) no se reproduce acá: los índices únicos de "user"
  // cuentan también las bajas, y soltarlos toma locks exclusivos sobre la tabla de la base configurada.
  // Lo cubren los tests unitarios del servicio y del controlador.
});
