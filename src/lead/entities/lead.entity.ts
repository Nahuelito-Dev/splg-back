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
import { Distributor } from '../../distributor/entities/distributor.entity';
import { User } from '../../users/entities/user.entity';
import {
  LeadDiscardReason,
  LeadSource,
  LeadStatus,
} from '../domain/lead.enums';

/**
 * Una distribuidora interesada en SPLG. Es información de la plataforma, no de
 * ninguna distribuidora: no lleva `distributorId` de tenant. La columna
 * `distributor_id` es la empresa que se creó desde el lead (cuando pasó a
 * `customer`), por eso la propiedad se llama distinto.
 */
@Check('CHK_lead_contacto', `"email" IS NOT NULL OR "phone" IS NOT NULL`)
@Check('CHK_lead_nombre', `btrim("contact_name") <> ''`)
@Check(
  'CHK_lead_descartado',
  `("status" = 'discarded') = ("discard_reason" IS NOT NULL)`,
)
@Check(
  'CHK_lead_motivo_otro',
  `"discard_reason" IS DISTINCT FROM 'other' OR btrim(coalesce("discard_note", '')) <> ''`,
)
@Check(
  'CHK_lead_cliente',
  `("status" = 'customer') = ("distributor_id" IS NOT NULL)`,
)
@Check(
  'CHK_lead_choferes',
  `"drivers_count" IS NULL OR "drivers_count" BETWEEN 0 AND 10000`,
)
@Check(
  'CHK_lead_pedidos',
  `"orders_per_day" IS NULL OR "orders_per_day" BETWEEN 0 AND 100000`,
)
@Check(
  'CHK_lead_mensaje',
  `"message" IS NULL OR char_length("message") <= 2000`,
)
@Check('CHK_lead_correo', `"email" IS NULL OR "email" = lower("email")`)
@Check(
  'CHK_lead_payload',
  `jsonb_typeof("form_payload") = 'object' AND ("utm" IS NULL OR jsonb_typeof("utm") = 'object')`,
)
// Los índices con orden descendente o parciales los crea la migración: TypeORM no los modela.
@Index('IDX_lead_estado_actividad', { synchronize: false })
@Index('IDX_lead_repetidos', { synchronize: false })
@Index('IDX_lead_correo', { synchronize: false })
@Index('IDX_lead_telefono', { synchronize: false })
@Entity('lead')
export class Lead {
  @PrimaryGeneratedColumn('uuid', { name: 'lead_id' })
  leadId!: string;

  @Column({ type: 'enum', enum: LeadSource, enumName: 'lead_source' })
  source!: LeadSource;

  @Column({
    type: 'enum',
    enum: LeadStatus,
    enumName: 'lead_status',
    default: LeadStatus.NEW,
  })
  status!: LeadStatus;

  @Column({ name: 'contact_name', type: 'varchar', length: 120 })
  contactName!: string;

  @Column({
    name: 'company_name',
    type: 'varchar',
    length: 160,
    nullable: true,
  })
  companyName!: string | null;

  @Column({ type: 'varchar', length: 120, nullable: true })
  city!: string | null;

  @Column({ name: 'drivers_count', type: 'int', nullable: true })
  driversCount!: number | null;

  @Column({ name: 'orders_per_day', type: 'int', nullable: true })
  ordersPerDay!: number | null;

  /** En minúsculas. */
  @Column({ type: 'varchar', length: 254, nullable: true })
  email!: string | null;

  /** E.164 (`+549…`). */
  @Column({ type: 'varchar', length: 32, nullable: true })
  phone!: string | null;

  @Column({ type: 'text', nullable: true })
  message!: string | null;

  /** El cuerpo completo que llegó, con todos sus campos. */
  @Column({ name: 'form_payload', type: 'jsonb', default: () => `'{}'` })
  formPayload!: Record<string, unknown>;

  @Column({ type: 'jsonb', nullable: true })
  utm!: Record<string, string> | null;

  @ManyToOne(() => User, {
    nullable: true,
    onDelete: 'SET NULL',
  })
  @JoinColumn({
    name: 'assigned_to',
    foreignKeyConstraintName: 'FK_lead_responsable',
  })
  assignee?: User | null;

  /** Quien del equipo de OrixTech se ocupa. */
  @Column({ name: 'assigned_to', type: 'uuid', nullable: true })
  assignedTo!: string | null;

  @Column({
    name: 'discard_reason',
    type: 'enum',
    enum: LeadDiscardReason,
    enumName: 'lead_discard_reason',
    nullable: true,
  })
  discardReason!: LeadDiscardReason | null;

  @Column({
    name: 'discard_note',
    type: 'varchar',
    length: 300,
    nullable: true,
  })
  discardNote!: string | null;

  @ManyToOne(() => Distributor, {
    nullable: true,
    onDelete: 'RESTRICT',
  })
  @JoinColumn({
    name: 'distributor_id',
    foreignKeyConstraintName: 'FK_lead_empresa',
  })
  convertedDistributor?: Distributor | null;

  /** La empresa creada desde este lead (sólo con `status = customer`). */
  @Column({ name: 'distributor_id', type: 'uuid', nullable: true })
  convertedDistributorId!: string | null;

  /** La alta guiada que lo convirtió. Sin clave foránea hasta que exista esa tabla (P7). */
  @Column({ name: 'onboarding_id', type: 'uuid', nullable: true })
  onboardingId!: string | null;

  @Column({ name: 'dedupe_key', type: 'varchar', length: 64, nullable: true })
  dedupeKey!: string | null;

  @Column({
    name: 'last_activity_at',
    type: 'timestamptz',
    default: () => 'now()',
  })
  lastActivityAt!: Date;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @DeleteDateColumn({ name: 'deleted_at', type: 'timestamptz', nullable: true })
  deletedAt!: Date | null;
}
