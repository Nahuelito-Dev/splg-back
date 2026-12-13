import { Check, Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import {
  RESULTADOS_DE_EVENTO,
  TIPOS_DE_EVENTO,
  type Integracion,
  type ResultadoDeEvento,
  type TipoDeEvento,
} from '../integraciones';
import {
  CHECK_INTEGRACION,
  CHECK_OPERACION,
} from './integration-call-minute.entity';

const lista = (valores: readonly string[]): string =>
  valores.map((v) => `'${v}'`).join(', ');

/**
 * Lo notable que pasó con una integración, una fila por evento (§5.4): fallas,
 * credenciales rechazadas, fallbacks, sondeos y la bitácora de webhooks. Todo
 * texto entra saneado. Es telemetría: fuera de la auditoría por triggers, sin
 * FK a la empresa (una empresa dada de baja no frena a la telemetría) y con
 * retención (30 días; 180 los de pagos de Mercado Pago).
 */
@Check('CHK_integration_event_integracion', CHECK_INTEGRACION)
@Check('CHK_integration_event_operacion', CHECK_OPERACION)
@Check('CHK_integration_event_tipo', `"kind" IN (${lista(TIPOS_DE_EVENTO)})`)
@Check(
  'CHK_integration_event_resultado',
  `"outcome" IN (${lista(RESULTADOS_DE_EVENTO)})`,
)
@Check(
  'CHK_integration_event_textos',
  `("error" IS NULL OR char_length("error") <= 300) AND ("response_excerpt" IS NULL OR char_length("response_excerpt") <= 1000)`,
)
// El orden DESC no lo modela TypeORM: los índices reales se crean en la migración.
@Index('IDX_integration_event_integracion', { synchronize: false })
@Index('IDX_integration_event_empresa', { synchronize: false })
@Index('IDX_integration_event_tipo', { synchronize: false })
@Index('IDX_integration_event_traza', ['traceId'])
@Entity('integration_event')
export class IntegrationEvent {
  @PrimaryGeneratedColumn('uuid', {
    name: 'event_id',
    primaryKeyConstraintName: 'PK_integration_event',
  })
  eventId!: string;

  @Column({ type: 'varchar', length: 30 })
  integration!: Integracion;

  @Column({ type: 'varchar', length: 40 })
  operation!: string;

  @Column({ type: 'varchar', length: 30 })
  kind!: TipoDeEvento;

  /** `null` = la plataforma, o un evento sin vincular a ninguna empresa. */
  @Column({ name: 'distributor_id', type: 'uuid', nullable: true })
  distributorId!: string | null;

  /** `false` = evento sin vincular (una firma que no coincide con ninguna cuenta). */
  @Column({ type: 'boolean', default: true })
  linked!: boolean;

  @Column({ type: 'varchar', length: 30 })
  outcome!: ResultadoDeEvento;

  @Column({ name: 'http_status', type: 'smallint', nullable: true })
  httpStatus!: number | null;

  @Column({ name: 'duration_ms', type: 'integer', nullable: true })
  durationMs!: number | null;

  /** Qué es la referencia (`payment`, `order`); nunca datos personales. */
  @Column({ name: 'ref_type', type: 'varchar', length: 30, nullable: true })
  refType!: string | null;

  @Column({ name: 'ref_id', type: 'varchar', length: 80, nullable: true })
  refId!: string | null;

  /** Error saneado, hasta 300 caracteres. */
  @Column({ type: 'text', nullable: true })
  error!: string | null;

  /** Recorte saneado de la respuesta del proveedor (sólo en fallas), hasta 1000 caracteres. */
  @Column({ name: 'response_excerpt', type: 'text', nullable: true })
  responseExcerpt!: string | null;

  @Column({ name: 'trace_id', type: 'varchar', length: 64, nullable: true })
  traceId!: string | null;

  @Column({
    name: 'created_at',
    type: 'timestamptz',
    default: () => 'now()',
  })
  createdAt!: Date;
}
