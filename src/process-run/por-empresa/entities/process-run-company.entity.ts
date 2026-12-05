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
import { ProcessRun } from '../../entities/process-run.entity';

/** Cómo terminó una empresa dentro de una corrida. */
export enum ProcessCompanyStatus {
  OK = 'ok',
  PARTIAL = 'partial',
  FAILED = 'failed',
  TIMEOUT = 'timeout',
  LOCKED = 'locked',
  CIRCUIT_OPEN = 'circuit_open',
  PAUSED = 'paused',
}

/**
 * Lo que pasó con una empresa en una corrida (DISENO-OBSERVABILIDAD §5.2).
 * Una empresa salteada por módulo o estado no tiene fila: sólo suma en
 * `process_run.companies.skipped`. Es telemetría: no entra en la auditoría de
 * datos (ver `TABLAS_EXCLUIDAS`) y se borra con su corrida.
 */
@Check(
  'CHK_process_run_company_duracion',
  `"duration_ms" IS NULL OR "duration_ms" >= 0`,
)
@Check(
  'CHK_process_run_company_contadores',
  `jsonb_typeof("counters") = 'object'`,
)
@Check(
  'CHK_process_run_company_error',
  `"error" IS NULL OR char_length("error") <= 300`,
)
@Check(
  'CHK_process_run_company_huella',
  `"error_fingerprint" IS NULL OR "error_fingerprint" ~ '^[0-9a-f]{16}$'`,
)
// El orden DESC no lo modela TypeORM: los índices reales se crean en la migración.
@Index('IDX_process_run_company_empresa', { synchronize: false })
@Index('IDX_process_run_company_estado', { synchronize: false })
@Entity('process_run_company')
export class ProcessRunCompany {
  @PrimaryColumn({
    name: 'run_id',
    type: 'uuid',
    primaryKeyConstraintName: 'PK_process_run_company',
  })
  runId!: string;

  @PrimaryColumn({
    name: 'distributor_id',
    type: 'uuid',
    primaryKeyConstraintName: 'PK_process_run_company',
  })
  distributorId!: string;

  @ManyToOne(() => ProcessRun, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'run_id',
    foreignKeyConstraintName: 'FK_process_run_company_run',
  })
  run?: ProcessRun;

  @ManyToOne(() => Distributor, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'distributor_id',
    foreignKeyConstraintName: 'FK_process_run_company_distributor',
  })
  distributor?: Distributor;

  /** Copia del proceso de la corrida, para consultar sin join. */
  @Column({
    type: 'enum',
    enum: ProcessName,
    enumName: 'process_run_process_enum',
  })
  process!: ProcessName;

  @Column({ name: 'started_at', type: 'timestamptz' })
  startedAt!: Date;

  /** `null` si la empresa no corrió (`paused`, `circuit_open`, `locked`). */
  @Column({ name: 'duration_ms', type: 'integer', nullable: true })
  durationMs!: number | null;

  @Column({
    type: 'enum',
    enum: ProcessCompanyStatus,
    enumName: 'process_company_status',
  })
  status!: ProcessCompanyStatus;

  /** Lo que el proceso devolvió para esa empresa. */
  @Column({ type: 'jsonb', default: () => `'{}'` })
  counters!: Record<string, number>;

  /** Error saneado (sin credenciales, correos ni teléfonos), hasta 300 caracteres. */
  @Column({ type: 'text', nullable: true })
  error!: string | null;

  @Column({
    name: 'error_fingerprint',
    type: 'char',
    length: 16,
    nullable: true,
  })
  errorFingerprint!: string | null;
}
