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
import { AdminNotification } from '../../../admin-notifications/entities/admin-notification.entity';
import { Distributor } from '../../../distributor/entities/distributor.entity';
import { Order } from '../../../order/entities/order.entity';
import { User } from '../../../users/entities/user.entity';
import {
  EstadoDelCorreo,
  IntentoDeEnvio,
  MotivoDeDescarte,
  TipoDeErrorDelCorreo,
} from '../domain/email-outbox';

/**
 * Cola de correos (outbox): cada correo que el sistema tiene que mandar queda
 * acá antes de salir, y un trabajador lo entrega con reintentos. `distributorId`
 * `null` es un correo de la plataforma. Es operación, no registro: el cuerpo se
 * purga a los 30 días y la fila a los 180 (el resultado queda en
 * `notification_log`). No entra en la auditoría de datos (ver `TABLAS_EXCLUIDAS`).
 * Un correo con credencial (reseteo, verificación) nunca guarda el enlace:
 * lleva `template` y se regenera al enviar.
 */
@Check(
  'CHK_email_outbox_estado',
  `"status" IN ('pending', 'sent', 'failed', 'discarded')`,
)
@Check('CHK_email_outbox_prioridad', `"priority" BETWEEN 0 AND 2`)
@Check('CHK_email_outbox_intentos', `"attempts" >= 0`)
@Check('CHK_email_outbox_max_intentos', `"max_attempts" BETWEEN 1 AND 20`)
@Check('CHK_email_outbox_reenvios', `"manual_resends" >= 0`)
@Check(
  'CHK_email_outbox_params',
  `"params" IS NULL OR jsonb_typeof("params") = 'object'`,
)
@Check(
  'CHK_email_outbox_credencial',
  `NOT "credential" OR ("html" IS NULL AND "template" IS NOT NULL)`,
)
@Check(
  'CHK_email_outbox_contenido',
  `"html" IS NOT NULL OR "template" IS NOT NULL OR "body_purged_at" IS NOT NULL`,
)
@Check(
  'CHK_email_outbox_destino',
  `"recipient_email" IS NOT NULL OR "body_purged_at" IS NOT NULL`,
)
@Check(
  'CHK_email_outbox_tipo_de_error',
  `"last_error_kind" IS NULL OR "last_error_kind" IN ('rate_limited', 'provider_down', 'timeout', 'invalid_recipient', 'rejected', 'config', 'render', 'unknown')`,
)
@Check(
  'CHK_email_outbox_motivo',
  `"discard_reason" IS NULL OR "discard_reason" IN ('expired', 'manual', 'not_configured', 'superseded')`,
)
@Check(
  'CHK_email_outbox_descartado',
  `"status" <> 'discarded' OR "discard_reason" IS NOT NULL`,
)
@Check(
  'CHK_email_outbox_enviado',
  `"status" <> 'sent' OR "sent_at" IS NOT NULL`,
)
// Un pendiente sin vigencia reintentaría para siempre (`config` no gasta intentos).
@Check(
  'CHK_email_outbox_vigencia',
  `"status" <> 'pending' OR "expires_at" IS NOT NULL`,
)
@Index('UQ_email_outbox_dedupe', ['dedupeKey'], { unique: true })
@Index('IDX_email_outbox_turno', ['priority', 'nextAttemptAt'], {
  where: `"status" = 'pending'`,
})
// Los índices con orden DESC no los modela TypeORM: se crean en la migración.
@Index('IDX_email_outbox_empresa', { synchronize: false })
@Index('IDX_email_outbox_plataforma', { synchronize: false })
@Index('IDX_email_outbox_pedido', ['relatedOrderId'])
@Entity('email_outbox')
export class EmailOutbox {
  @PrimaryGeneratedColumn('uuid', { name: 'email_outbox_id' })
  emailOutboxId!: string;

  @ManyToOne(() => Distributor, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'distributor_id',
    foreignKeyConstraintName: 'FK_email_outbox_distribuidora',
  })
  distributor?: Distributor | null;

  @Column({ name: 'distributor_id', type: 'uuid', nullable: true })
  distributorId!: string | null;

  @Column({ type: 'varchar', length: 60 })
  type!: string;

  @Column({ type: 'varchar', length: 60, nullable: true })
  template!: string | null;

  /** Datos para armar el correo al enviar. Nunca un enlace ni un token. */
  @Column({ type: 'jsonb', nullable: true })
  params!: Record<string, unknown> | null;

  @Column({ type: 'boolean', default: false })
  credential!: boolean;

  /** El correo completo; se pone en `null` al purgar el cuerpo. */
  @Column({
    name: 'recipient_email',
    type: 'varchar',
    length: 254,
    nullable: true,
  })
  recipientEmail!: string | null;

  @Column({ name: 'recipient_masked', type: 'varchar', length: 120 })
  recipientMasked!: string;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'recipient_user_id',
    foreignKeyConstraintName: 'FK_email_outbox_destinatario',
  })
  recipientUser?: User | null;

  @Column({ name: 'recipient_user_id', type: 'uuid', nullable: true })
  recipientUserId!: string | null;

  @Column({ type: 'varchar', length: 200 })
  subject!: string;

  @Column({ type: 'text', nullable: true })
  html!: string | null;

  @Column({ type: 'text', nullable: true })
  text!: string | null;

  @Column({ type: 'varchar', length: 10, default: EstadoDelCorreo.PENDING })
  status!: EstadoDelCorreo;

  /** 0 cuenta (reseteo, verificación), 1 operativo, 2 resumen. */
  @Column({ type: 'smallint', default: 1 })
  priority!: number;

  @Column({ type: 'integer', default: 0 })
  attempts!: number;

  @Column({ name: 'max_attempts', type: 'smallint', default: 8 })
  maxAttempts!: number;

  @Column({
    name: 'next_attempt_at',
    type: 'timestamptz',
    default: () => 'now()',
  })
  nextAttemptAt!: Date;

  /** Quién tiene la toma: el trabajador sólo renueva y cierra lo que lleva su token. */
  @Column({ name: 'lock_token', type: 'uuid', nullable: true })
  lockToken!: string | null;

  /** La toma del trabajador: en el futuro, el correo está en curso. */
  @Column({ name: 'locked_until', type: 'timestamptz', nullable: true })
  lockedUntil!: Date | null;

  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true })
  expiresAt!: Date | null;

  @Column({ name: 'last_error', type: 'varchar', length: 300, nullable: true })
  lastError!: string | null;

  @Column({
    name: 'last_error_kind',
    type: 'varchar',
    length: 20,
    nullable: true,
  })
  lastErrorKind!: TipoDeErrorDelCorreo | null;

  /** Los últimos 10 intentos. */
  @Column({ name: 'attempt_log', type: 'jsonb', default: () => `'[]'` })
  attemptLog!: IntentoDeEnvio[];

  @Column({
    name: 'provider_message_id',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  providerMessageId!: string | null;

  @Column({ name: 'dedupe_key', type: 'varchar', length: 200 })
  dedupeKey!: string;

  /** Entra en la clave de idempotencia hacia el proveedor: un reenvío manual es otro envío. */
  @Column({ name: 'manual_resends', type: 'smallint', default: 0 })
  manualResends!: number;

  @ManyToOne(() => AdminNotification, {
    nullable: true,
    onDelete: 'SET NULL',
  })
  @JoinColumn({
    name: 'admin_notification_id',
    foreignKeyConstraintName: 'FK_email_outbox_aviso_admin',
  })
  adminNotification?: AdminNotification | null;

  @Column({ name: 'admin_notification_id', type: 'uuid', nullable: true })
  adminNotificationId!: string | null;

  @ManyToOne(() => Order, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'related_order_id',
    foreignKeyConstraintName: 'FK_email_outbox_pedido',
  })
  relatedOrder?: Order | null;

  @Column({ name: 'related_order_id', type: 'uuid', nullable: true })
  relatedOrderId!: string | null;

  @Column({ name: 'trace_id', type: 'varchar', length: 64, nullable: true })
  traceId!: string | null;

  @Column({
    name: 'discard_reason',
    type: 'varchar',
    length: 30,
    nullable: true,
  })
  discardReason!: MotivoDeDescarte | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'discarded_by',
    foreignKeyConstraintName: 'FK_email_outbox_descartado_por',
  })
  discardedByUser?: User | null;

  @Column({ name: 'discarded_by', type: 'uuid', nullable: true })
  discardedBy!: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'resent_by',
    foreignKeyConstraintName: 'FK_email_outbox_reenviado_por',
  })
  resentByUser?: User | null;

  @Column({ name: 'resent_by', type: 'uuid', nullable: true })
  resentBy!: string | null;

  /** Del último reenvío manual: sostiene la espera de 60 s entre reenvíos. */
  @Column({ name: 'resent_at', type: 'timestamptz', nullable: true })
  resentAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @Column({ name: 'sent_at', type: 'timestamptz', nullable: true })
  sentAt!: Date | null;

  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true })
  closedAt!: Date | null;

  @Column({ name: 'body_purged_at', type: 'timestamptz', nullable: true })
  bodyPurgedAt!: Date | null;
}
