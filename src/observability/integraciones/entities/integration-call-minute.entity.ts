import { Check, Column, Entity, Index, PrimaryColumn } from 'typeorm';
import {
  INTEGRACIONES,
  SIN_EMPRESA,
  TODAS_LAS_OPERACIONES,
  type Integracion,
} from '../integraciones';

const lista = (valores: readonly string[]): string =>
  valores.map((v) => `'${v}'`).join(', ');

export const CHECK_INTEGRACION = `"integration" IN (${lista(INTEGRACIONES)})`;
export const CHECK_OPERACION = `"operation" IN (${lista(TODAS_LAS_OPERACIONES)})`;

/**
 * Las llamadas a una integración en un minuto, por operación y empresa
 * (DISENO-OBSERVABILIDAD §5.4). `distributor_key` es la empresa o `SIN_EMPRESA`
 * si la llamada es de la plataforma (evita el NULL en la clave primaria).
 * Cada instancia vuelca sus baldes sumando en la misma fila. Es telemetría:
 * fuera de la auditoría por triggers y sin FK que impida operar.
 */
@Check('CHK_integration_call_minute_integracion', CHECK_INTEGRACION)
@Check('CHK_integration_call_minute_operacion', CHECK_OPERACION)
@Check(
  'CHK_integration_call_minute_contadores',
  `"calls" >= 0 AND "errors" >= 0 AND "timeouts" >= 0 AND "fallbacks" >= 0 AND "rejected" >= 0 AND "sum_ms" >= 0 AND "max_ms" >= 0`,
)
@Index('IDX_integration_call_minute_bucket', ['bucket'])
@Entity('integration_call_minute')
export class IntegrationCallMinute {
  @PrimaryColumn({
    type: 'varchar',
    length: 30,
    primaryKeyConstraintName: 'PK_integration_call_minute',
  })
  integration!: Integracion;

  @PrimaryColumn({
    type: 'varchar',
    length: 40,
    primaryKeyConstraintName: 'PK_integration_call_minute',
  })
  operation!: string;

  @PrimaryColumn({
    name: 'distributor_key',
    type: 'uuid',
    default: SIN_EMPRESA,
    primaryKeyConstraintName: 'PK_integration_call_minute',
  })
  distributorKey!: string;

  @PrimaryColumn({
    type: 'timestamptz',
    primaryKeyConstraintName: 'PK_integration_call_minute',
  })
  bucket!: Date;

  @Column({ type: 'integer', default: 0 })
  calls!: number;

  @Column({ type: 'integer', default: 0 })
  errors!: number;

  @Column({ type: 'integer', default: 0 })
  timeouts!: number;

  @Column({ type: 'integer', default: 0 })
  fallbacks!: number;

  @Column({ type: 'integer', default: 0 })
  rejected!: number;

  @Column({ name: 'sum_ms', type: 'bigint', default: 0 })
  sumMs!: string;

  @Column({ name: 'max_ms', type: 'integer', default: 0 })
  maxMs!: number;

  @Column({ name: 'lat_le_100', type: 'integer', default: 0 })
  latLe100!: number;

  @Column({ name: 'lat_le_300', type: 'integer', default: 0 })
  latLe300!: number;

  @Column({ name: 'lat_le_1000', type: 'integer', default: 0 })
  latLe1000!: number;

  @Column({ name: 'lat_le_3000', type: 'integer', default: 0 })
  latLe3000!: number;

  @Column({ name: 'lat_gt_3000', type: 'integer', default: 0 })
  latGt3000!: number;
}
