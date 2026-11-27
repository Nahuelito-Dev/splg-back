import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';

/** Los documentos legales que se aceptan al registrarse. */
export enum TipoDeDocumentoLegal {
  TERMS = 'TERMS',
  PRIVACY = 'PRIVACY',
}

/**
 * El consentimiento de un usuario a una versión de un documento legal (Ley
 * 25.326): una fila por documento aceptado, con cuándo y desde dónde. Nace en
 * la misma transacción del alta y nunca se modifica ni se borra: no tiene
 * borrado lógico porque es un registro de un hecho, y la FK es `RESTRICT`.
 */
@Index('UQ_user_consent_documento', ['userId', 'documentType', 'version'], {
  unique: true,
})
@Check('CHK_user_consent_tipo', `"document_type" IN ('TERMS', 'PRIVACY')`)
@Entity('user_consent')
export class UserConsent {
  @PrimaryGeneratedColumn('uuid', {
    name: 'consent_id',
    primaryKeyConstraintName: 'PK_user_consent',
  })
  consentId!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'user_id',
    foreignKeyConstraintName: 'FK_user_consent_usuario',
  })
  user?: User;

  @Column({ name: 'document_type', type: 'varchar', length: 10 })
  documentType!: TipoDeDocumentoLegal;

  @Column({ type: 'varchar', length: 40 })
  version!: string;

  @Column({ name: 'accepted_at', type: 'timestamptz' })
  acceptedAt!: Date;

  @Column({ type: 'varchar', length: 45, nullable: true })
  ip!: string | null;

  @Column({ name: 'user_agent', type: 'varchar', length: 255, nullable: true })
  userAgent!: string | null;
}
