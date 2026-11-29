import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Distributor } from '../../distributor/entities/distributor.entity';
import { User } from '../../users/entities/user.entity';
import { SubscriptionStatus } from '../modules/entities/distributor-subscription.entity';

/** Los estados que maneja la plataforma a mano (la máquina de `CompanyStatusService`). */
export const CHECK_ESTADO_NUEVO = `"new_status" IN ('trial', 'active', 'suspended')`;
/** El anterior puede ser cualquiera de la suscripción (la reconciliación de la 340 parte de lo que haya). */
export const CHECK_ESTADO_ANTERIOR = `"previous_status" IN ('trial', 'active', 'past_due', 'restricted', 'suspended', 'cancelled')`;
/** El mismo largo que pide el DTO (5 a 500, sin contar espacios de las puntas). */
export const CHECK_MOTIVO = `char_length(btrim("reason")) BETWEEN 5 AND 500`;

/**
 * Registro inmutable de los cambios de estado de una empresa (suspender,
 * reactivar, pasar a prueba): de qué a qué, por qué, quién y cuándo. Lo escribe
 * sólo `CompanyStatusService` (y la reconciliación de la migración 340, sin
 * actor). Auditado por trigger como el resto.
 */
@Entity('company_status_history')
@Index('IDX_company_status_history_distributor_created', [
  'distributorId',
  'createdAt',
])
@Check('CHK_company_status_history_previous', CHECK_ESTADO_ANTERIOR)
@Check('CHK_company_status_history_new', CHECK_ESTADO_NUEVO)
@Check(
  'CHK_company_status_history_changed',
  `"previous_status" <> "new_status"`,
)
@Check('CHK_company_status_history_reason', CHECK_MOTIVO)
export class CompanyStatusHistory {
  @PrimaryGeneratedColumn('uuid', {
    name: 'company_status_history_id',
    primaryKeyConstraintName: 'PK_company_status_history',
  })
  companyStatusHistoryId!: string;

  @Column({ name: 'distributor_id', type: 'uuid' })
  distributorId!: string;

  @ManyToOne(() => Distributor, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'distributor_id',
    foreignKeyConstraintName: 'FK_company_status_history_distributor',
  })
  distributor?: Distributor;

  @Column({ name: 'previous_status', type: 'varchar', length: 20 })
  previousStatus!: SubscriptionStatus;

  @Column({ name: 'new_status', type: 'varchar', length: 20 })
  newStatus!: SubscriptionStatus;

  @Column({ type: 'varchar', length: 500 })
  reason!: string;

  /** Quién lo cambió; null sólo en las filas de la reconciliación de la migración. */
  @Column({ name: 'actor_user_id', type: 'uuid', nullable: true })
  actorUserId!: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'actor_user_id',
    foreignKeyConstraintName: 'FK_company_status_history_actor',
  })
  actor?: User | null;

  /** Foto del nombre: el historial conserva quién intervino aunque cambie su perfil. */
  @Column({ name: 'actor_name', type: 'varchar', length: 160 })
  actorName!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
