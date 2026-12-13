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
import { User } from '../../users/entities/user.entity';
import { LeadEventType, LeadStatus } from '../domain/lead.enums';
import { Lead } from './lead.entity';

/**
 * El historial de un lead. Sólo se agrega: un trigger de la base impide el
 * UPDATE y el DELETE.
 */
@Check('CHK_lead_event_nota', `"note" IS NULL OR char_length("note") <= 2000`)
@Index('IDX_lead_event_lead', { synchronize: false })
@Entity('lead_event')
export class LeadEvent {
  @PrimaryGeneratedColumn('uuid', { name: 'event_id' })
  eventId!: string;

  @ManyToOne(() => Lead, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'lead_id',
    foreignKeyConstraintName: 'FK_lead_event_lead',
  })
  lead?: Lead;

  @Column({ name: 'lead_id', type: 'uuid' })
  leadId!: string;

  @Column({ type: 'enum', enum: LeadEventType, enumName: 'lead_event_type' })
  type!: LeadEventType;

  @Column({
    name: 'from_status',
    type: 'enum',
    enum: LeadStatus,
    enumName: 'lead_status',
    nullable: true,
  })
  fromStatus!: LeadStatus | null;

  @Column({
    name: 'to_status',
    type: 'enum',
    enum: LeadStatus,
    enumName: 'lead_status',
    nullable: true,
  })
  toStatus!: LeadStatus | null;

  @Column({ type: 'text', nullable: true })
  note!: string | null;

  @Column({ type: 'jsonb', nullable: true })
  payload!: Record<string, unknown> | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'NO ACTION' })
  @JoinColumn({
    name: 'actor_user_id',
    foreignKeyConstraintName: 'FK_lead_event_actor',
  })
  actor?: User | null;

  /** Quién lo hizo; `null` si fue el sistema (el formulario, el recordatorio). */
  @Column({ name: 'actor_user_id', type: 'uuid', nullable: true })
  actorUserId!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
