import {
  Check,
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Distributor } from '../../../distributor/entities/distributor.entity';
import { User } from '../../../users/entities/user.entity';
import { ProcessName } from '../../domain/process-catalog';

/**
 * La pausa de un proceso automático (DISENO-OBSERVABILIDAD §5.3), del proceso
 * entero (`distributor_id` nulo) o de una empresa. Es configuración: entra en
 * la auditoría por triggers. Reanudar es la baja lógica de la fila; con
 * `paused_until`, la pausa deja de regir sola a esa hora.
 *
 * `reason` es interno de la plataforma; a la empresa sólo le llega
 * `public_message` (D-O11).
 */
@Check(
  'CHK_process_control_motivo',
  `char_length(btrim("reason")) BETWEEN 10 AND 300`,
)
@Check(
  'CHK_process_control_mensaje',
  `"public_message" IS NULL OR char_length(btrim("public_message")) BETWEEN 1 AND 200`,
)
@Check(
  'CHK_process_control_vencimiento',
  `"paused_until" IS NULL OR "paused_until" > "created_at"`,
)
// Único parcial sobre una expresión (`COALESCE` de la empresa): lo crea la migración.
@Index('UQ_process_control_vigente', { synchronize: false })
@Entity('process_control')
export class ProcessControl {
  @PrimaryGeneratedColumn('uuid', {
    name: 'control_id',
    primaryKeyConstraintName: 'PK_process_control',
  })
  controlId!: string;

  @Column({
    type: 'enum',
    enum: ProcessName,
    enumName: 'process_run_process_enum',
  })
  process!: ProcessName;

  /** `null`: pausa del proceso entero. */
  @Column({ name: 'distributor_id', type: 'uuid', nullable: true })
  distributorId!: string | null;

  @ManyToOne(() => Distributor, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'distributor_id',
    foreignKeyConstraintName: 'FK_process_control_distributor',
  })
  distributor?: Distributor | null;

  @Column({ type: 'boolean', default: true })
  paused!: boolean;

  @Column({ type: 'varchar', length: 300 })
  reason!: string;

  @Column({
    name: 'public_message',
    type: 'varchar',
    length: 200,
    nullable: true,
  })
  publicMessage!: string | null;

  @Column({ name: 'paused_until', type: 'timestamptz', nullable: true })
  pausedUntil!: Date | null;

  @Column({ name: 'updated_by', type: 'uuid' })
  updatedBy!: string;

  @ManyToOne(() => User, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'updated_by',
    foreignKeyConstraintName: 'FK_process_control_updated_by',
  })
  updatedByUser?: User;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @DeleteDateColumn({ name: 'deleted_at', type: 'timestamptz' })
  deletedAt!: Date | null;
}
