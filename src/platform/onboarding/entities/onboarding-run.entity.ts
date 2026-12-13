import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Distributor } from '../../../distributor/entities/distributor.entity';
import { User } from '../../../users/entities/user.entity';

export enum OnboardingRunStatus {
  /** Intento registrado antes de crear la cuenta de Firebase; todavía no terminó. */
  PENDING = 'pending',
  COMPLETED = 'completed',
  FAILED = 'failed',
}

/** Una plantilla copiada en un alta: cuál, qué versión y cuántas filas dejó. */
export interface PlantillaAplicada {
  kind: string;
  templateId: string;
  name: string;
  version: number;
  created: number;
}

export const CHECK_ESTADO_DEL_ALTA = `"status" IN ('pending', 'completed', 'failed')`;
/** Un alta completa tiene su empresa; una fallida o en curso no tiene ninguna. */
export const CHECK_EMPRESA_DEL_ALTA = `("status" = 'completed') = ("distributor_id" IS NOT NULL)`;
/** Sólo la fallida tiene error; la completa y la que está en curso, no. */
export const CHECK_ERROR_DEL_ALTA = `("status" = 'failed') = ("error" IS NOT NULL)`;
/** Un alta completa tiene su primer administrador; una fallida o en curso, no. */
export const CHECK_ADMIN_DEL_ALTA = `("status" = 'completed') = ("admin_user_id" IS NOT NULL)`;
export const CHECK_PEDIDO_DEL_ALTA = `COALESCE(jsonb_typeof("request") = 'object', false)`;
export const CHECK_PLANTILLAS_DEL_ALTA = `COALESCE(jsonb_typeof("templates_applied") = 'array', false)`;
export const CHECK_HUELLA_DEL_ALTA = `"request_hash" ~ '^[0-9a-f]{64}$'`;

/**
 * Registro de un alta guiada (DISENO-PLATAFORMA-ORIXTECH §4.5). La
 * `idempotency_key` es única: un reintento con la misma clave devuelve el alta
 * ya hecha en vez de crear otra empresa, y `request_hash` distingue el
 * reintento de un pedido distinto con la misma clave. `request` guarda lo
 * pedido (nunca una contraseña: el alta no maneja ninguna) y
 * `templates_applied` qué plantillas se copiaron y en qué versión, sólo como
 * trazabilidad.
 *
 * El intento se registra `pending` ANTES de crear la cuenta de Firebase y el
 * uid se anota en `orphan_firebase_uid` apenas Firebase lo devuelve: así, si el
 * proceso se cae entre la cuenta y la transacción, queda rastro. La transacción
 * lo pasa a `completed` (y limpia el uid: la cuenta ya es del usuario). Un alta
 * fallida deja `error` y, si la cuenta no se pudo borrar, su uid. La limpieza
 * programada (`OnboardingCleanupService`) borra las cuentas de las fallidas y
 * de las `pending` abandonadas.
 */
@Entity('onboarding_run')
@Index('IDX_onboarding_run_created', ['createdAt'])
@Check('CHK_onboarding_run_estado', CHECK_ESTADO_DEL_ALTA)
@Check('CHK_onboarding_run_empresa', CHECK_EMPRESA_DEL_ALTA)
@Check('CHK_onboarding_run_error', CHECK_ERROR_DEL_ALTA)
@Check('CHK_onboarding_run_admin', CHECK_ADMIN_DEL_ALTA)
@Check('CHK_onboarding_run_pedido', CHECK_PEDIDO_DEL_ALTA)
@Check('CHK_onboarding_run_plantillas', CHECK_PLANTILLAS_DEL_ALTA)
@Check('CHK_onboarding_run_huella', CHECK_HUELLA_DEL_ALTA)
export class OnboardingRun {
  @PrimaryGeneratedColumn('uuid', {
    name: 'onboarding_id',
    primaryKeyConstraintName: 'PK_onboarding_run',
  })
  onboardingId!: string;

  @Column({ name: 'distributor_id', type: 'uuid', nullable: true })
  distributorId!: string | null;

  @ManyToOne(() => Distributor, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'distributor_id',
    foreignKeyConstraintName: 'FK_onboarding_run_distributor',
  })
  distributor?: Distributor | null;

  @Index('UQ_onboarding_run_idempotency_key', { unique: true })
  @Column({ name: 'idempotency_key', type: 'uuid' })
  idempotencyKey!: string;

  @Column({ name: 'request_hash', type: 'char', length: 64 })
  requestHash!: string;

  @Column({ name: 'status', type: 'varchar', length: 12 })
  status!: OnboardingRunStatus;

  @Column({ name: 'request', type: 'jsonb' })
  request!: Record<string, unknown>;

  @Column({ name: 'templates_applied', type: 'jsonb', default: () => `'[]'` })
  templatesApplied!: PlantillaAplicada[];

  @Column({ name: 'admin_user_id', type: 'uuid', nullable: true })
  adminUserId!: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'admin_user_id',
    foreignKeyConstraintName: 'FK_onboarding_run_admin_user',
  })
  adminUser?: User | null;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string;

  @ManyToOne(() => User, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'created_by',
    foreignKeyConstraintName: 'FK_onboarding_run_created_by',
  })
  createdByUser?: User;

  @Column({ name: 'error', type: 'varchar', length: 300, nullable: true })
  error!: string | null;

  @Column({
    name: 'orphan_firebase_uid',
    type: 'varchar',
    length: 128,
    nullable: true,
  })
  orphanFirebaseUid!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
