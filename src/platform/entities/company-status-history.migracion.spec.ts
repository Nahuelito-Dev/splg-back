import { getMetadataArgsStorage, type QueryRunner } from 'typeorm';
import {
  EstadosDeEmpresa1795000000340,
  MOTIVO_DE_LA_RECONCILIACION,
} from '../../migrations/1795000000340-EstadosDeEmpresa';
import {
  CHECK_ESTADO_ANTERIOR,
  CHECK_ESTADO_NUEVO,
  CHECK_MOTIVO,
  CompanyStatusHistory,
} from './company-status-history.entity';
import {
  MOTIVO_DE_LA_RECONCILIACION_342,
  ReflejoDelEstadoDeEmpresa1795000000342,
} from '../../migrations/1795000000342-ReflejoDelEstadoDeEmpresa';

/**
 * La migración 340 y la entidad dicen lo mismo (los nombres de las
 * restricciones son los que mira `migration:generate`; el e2e
 * `migraciones-sin-diff` lo controla contra Postgres) y la reconciliación
 * hace lo que promete. Sin base: se leen las sentencias.
 */
describe('migración 340: historial de estados de la empresa', () => {
  const sentencias: Array<[string, unknown[] | undefined]> = [];

  beforeAll(async () => {
    const runner = {
      query: (sql: string, p?: unknown[]) => {
        sentencias.push([sql, p]);
        return Promise.resolve();
      },
    } as unknown as QueryRunner;
    await new EstadosDeEmpresa1795000000340().up(runner);
  });

  const todo = () => sentencias.map(([sql]) => sql).join('\n');

  it('cada CHECK de la entidad está en la migración con su nombre y su expresión', () => {
    const checks = getMetadataArgsStorage().checks.filter(
      (c) => c.target === CompanyStatusHistory,
    );
    expect(checks.map((c) => c.name).sort()).toEqual([
      'CHK_company_status_history_changed',
      'CHK_company_status_history_new',
      'CHK_company_status_history_previous',
      'CHK_company_status_history_reason',
    ]);
    for (const c of checks) {
      expect(todo()).toContain(
        `CONSTRAINT "${c.name}" CHECK (${c.expression})`,
      );
    }
    expect(CHECK_MOTIVO).toBe(`char_length(btrim("reason")) BETWEEN 5 AND 500`);
    expect(CHECK_ESTADO_NUEVO).not.toContain('past_due');
    expect(CHECK_ESTADO_ANTERIOR).toContain('past_due');
  });

  it('las FK, el PK y el índice llevan los nombres que declara la entidad', () => {
    for (const nombre of [
      'PK_company_status_history',
      'FK_company_status_history_distributor',
      'FK_company_status_history_actor',
      'IDX_company_status_history_distributor_created',
    ]) {
      expect(todo()).toContain(`"${nombre}"`);
    }
    expect(todo()).toContain('"actor_user_id" uuid,');
  });

  it('reconcilia: la suspendida por distributor.status queda suspendida en la suscripción, con historial sin actor', () => {
    const [sql, params] = sentencias[sentencias.length - 1];
    expect(sql).toContain(`d."status"::text = 'suspended'`);
    expect(sql).toContain(`s."status"::text <> 'suspended'`);
    expect(sql).toContain(`SET "status" = 'suspended'`);
    expect(sql).toContain('INSERT INTO "company_status_history"');
    expect(sql).toContain("NULL, 'Migración de datos'");
    expect(params).toEqual([MOTIVO_DE_LA_RECONCILIACION]);
    expect(MOTIVO_DE_LA_RECONCILIACION.trim().length).toBeGreaterThanOrEqual(5);
    expect(MOTIVO_DE_LA_RECONCILIACION.length).toBeLessThanOrEqual(500);
  });
});

describe('migración 342: el reflejo del estado en los dos sentidos', () => {
  const sentencias: Array<[string, unknown[] | undefined]> = [];
  const FILA = {
    id: 'h-340',
    distributor_id: 'd-1',
    previous_status: 'active',
    new_status: 'suspended',
    reason: MOTIVO_DE_LA_RECONCILIACION,
    actor_name: 'Migración de datos',
  };

  beforeAll(async () => {
    const query = (sql: string, p?: unknown[]) => {
      sentencias.push([sql, p]);
      return Promise.resolve(
        sql.includes('NOT EXISTS') && sql.includes('FROM "audit"')
          ? [FILA]
          : [],
      );
    };
    const runner = { query, manager: { query } } as unknown as QueryRunner;
    await new ReflejoDelEstadoDeEmpresa1795000000342().up(runner);
  });

  it('asienta una sola vez las filas que dejó la 340 sin trigger (Alta, sistema)', () => {
    const [busqueda, params] = sentencias[0];
    expect(busqueda).toContain('"actor_user_id" IS NULL');
    expect(busqueda).toContain(`a."entity" = 'CompanyStatusHistory'`);
    expect(params).toEqual([MOTIVO_DE_LA_RECONCILIACION]);
    const [asiento, valores] = sentencias[1];
    expect(asiento).toContain('INSERT INTO "audit"');
    expect(valores?.slice(1, 6)).toEqual([
      1,
      null,
      'd-1',
      'CompanyStatusHistory',
      'h-340',
    ]);
    expect(JSON.parse(valores?.[7] as string)).toEqual(
      expect.arrayContaining([
        {
          field: 'reason',
          old_value: null,
          new_value: MOTIVO_DE_LA_RECONCILIACION,
        },
      ]),
    );
  });

  it('ficha suspendida y suscripción no: suspende la suscripción con historial propio (gana la suspensión)', () => {
    const [sql, params] = sentencias[2];
    expect(sql).toContain(
      `d."status"::text = 'suspended' AND s."status"::text <> 'suspended'`,
    );
    expect(sql).toContain('INSERT INTO "company_status_history"');
    expect(params).toEqual([MOTIVO_DE_LA_RECONCILIACION_342]);
    expect(MOTIVO_DE_LA_RECONCILIACION_342).not.toBe(
      MOTIVO_DE_LA_RECONCILIACION,
    );
  });

  it('suscripción suspendida y ficha activa: la ficha pasa a suspended; nunca reactiva', () => {
    const [sql] = sentencias[3];
    expect(sql).toContain(`SET "status" = 'suspended'`);
    expect(sql).toContain(`s."status"::text = 'suspended'`);
    expect(sql).toContain(`d."status"::text <> 'suspended'`);
    expect(todoLo342()).not.toMatch(/SET "status" = 'active'/);
    expect(sentencias).toHaveLength(4);
  });

  const todoLo342 = () => sentencias.map(([sql]) => sql).join('\n');
});
