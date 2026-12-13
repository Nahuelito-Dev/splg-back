import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { LeadIngestOutcome } from '../domain/lead.enums';
import { Lead } from './lead.entity';

/**
 * Las claves de idempotencia del alta pública: qué cuerpo (hash) se mandó con
 * cada `Idempotency-Key` y a qué lead llevó. Es registro técnico, no se audita.
 */
@Entity('lead_ingest')
export class LeadIngest {
  @PrimaryColumn({ name: 'idempotency_key', type: 'uuid' })
  idempotencyKey!: string;

  /** SHA-256 del cuerpo crudo, en hex. */
  @Column({ name: 'body_hash', type: 'varchar', length: 64 })
  bodyHash!: string;

  @Column({
    type: 'enum',
    enum: LeadIngestOutcome,
    enumName: 'lead_ingest_outcome',
  })
  outcome!: LeadIngestOutcome;

  @ManyToOne(() => Lead, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'lead_id',
    foreignKeyConstraintName: 'FK_lead_ingest_lead',
  })
  lead?: Lead;

  @Column({ name: 'lead_id', type: 'uuid' })
  leadId!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
