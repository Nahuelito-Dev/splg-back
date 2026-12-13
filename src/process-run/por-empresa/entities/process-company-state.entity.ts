import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { Distributor } from '../../../distributor/entities/distributor.entity';
import { ProcessName } from '../../domain/process-catalog';
import { ProcessCompanyStatus } from './process-run-company.entity';

/**
 * El estado vigente de un proceso en una empresa (DISENO-OBSERVABILIDAD §5.2):
 * una fila por par. Es lo que lee la matriz proceso × empresa sin barrer el
 * historial. `circuit_open_until` es el espejo del cortacircuito, cuya fuente
 * de verdad sigue en Redis. `last_activity_*` guarda la última vez que el
 * proceso hizo trabajo para la empresa (no «no le tocaba»), que es lo que se
 * le muestra en la tarjeta de estado del módulo.
 *
 * Telemetría: fuera de la auditoría de datos (ver `TABLAS_EXCLUIDAS`).
 */
@Check('CHK_process_company_state_fallas', `"consecutive_failures" >= 0`)
@Check(
  'CHK_process_company_state_error',
  `"last_error" IS NULL OR char_length("last_error") <= 300`,
)
@Check(
  'CHK_process_company_state_actividad',
  `"last_activity_counters" IS NULL OR jsonb_typeof("last_activity_counters") = 'object'`,
)
@Index('IDX_process_company_state_empresa', ['distributorId'])
@Entity('process_company_state')
export class ProcessCompanyState {
  @PrimaryColumn({
    type: 'enum',
    enum: ProcessName,
    enumName: 'process_run_process_enum',
    primaryKeyConstraintName: 'PK_process_company_state',
  })
  process!: ProcessName;

  @PrimaryColumn({
    name: 'distributor_id',
    type: 'uuid',
    primaryKeyConstraintName: 'PK_process_company_state',
  })
  distributorId!: string;

  @ManyToOne(() => Distributor, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'distributor_id',
    foreignKeyConstraintName: 'FK_process_company_state_distributor',
  })
  distributor?: Distributor;

  @Column({
    name: 'last_status',
    type: 'enum',
    enum: ProcessCompanyStatus,
    enumName: 'process_company_status',
  })
  lastStatus!: ProcessCompanyStatus;

  @Column({ name: 'last_run_at', type: 'timestamptz' })
  lastRunAt!: Date;

  @Column({ name: 'last_ok_at', type: 'timestamptz', nullable: true })
  lastOkAt!: Date | null;

  @Column({ name: 'last_failure_at', type: 'timestamptz', nullable: true })
  lastFailureAt!: Date | null;

  /** Error saneado de la última falla; se limpia cuando vuelve a salir bien. */
  @Column({ name: 'last_error', type: 'text', nullable: true })
  lastError!: string | null;

  @Column({ name: 'consecutive_failures', type: 'integer', default: 0 })
  consecutiveFailures!: number;

  @Column({ name: 'circuit_open_until', type: 'timestamptz', nullable: true })
  circuitOpenUntil!: Date | null;

  @Column({ name: 'last_activity_at', type: 'timestamptz', nullable: true })
  lastActivityAt!: Date | null;

  @Column({ name: 'last_activity_counters', type: 'jsonb', nullable: true })
  lastActivityCounters!: Record<string, number> | null;

  @Column({ name: 'updated_at', type: 'timestamptz', default: () => 'now()' })
  updatedAt!: Date;
}
