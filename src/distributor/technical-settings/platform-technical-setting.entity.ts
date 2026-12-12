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
import { User } from '../../users/entities/user.entity';
import { Distributor } from '../entities/distributor.entity';
import { CHECK_VALOR_DEL_AJUSTE } from './technical-settings';

export const CHECK_MOTIVO_DEL_AJUSTE = `char_length(btrim("reason")) BETWEEN 5 AND 500`;

/**
 * Valor de un ajuste técnico fijado por la plataforma. Sin empresa es el valor
 * general; con empresa, la excepción de esa empresa. Rige la excepción, si no
 * el general y si no el de fábrica. `value` nulo es un ajuste quitado: la fila
 * queda con quién lo quitó y por qué.
 */
@Entity('platform_technical_setting')
@Index('UQ_platform_technical_setting_general', ['settingKey'], {
  unique: true,
  where: '"distributor_id" IS NULL',
})
@Index(
  'UQ_platform_technical_setting_empresa',
  ['distributorId', 'settingKey'],
  { unique: true, where: '"distributor_id" IS NOT NULL' },
)
@Check('CHK_platform_technical_setting_valor', CHECK_VALOR_DEL_AJUSTE)
@Check('CHK_platform_technical_setting_motivo', CHECK_MOTIVO_DEL_AJUSTE)
export class PlatformTechnicalSetting {
  @PrimaryGeneratedColumn('uuid', {
    name: 'technical_setting_id',
    primaryKeyConstraintName: 'PK_platform_technical_setting',
  })
  technicalSettingId!: string;

  @Column({ name: 'setting_key', type: 'varchar', length: 80 })
  settingKey!: string;

  @Column({ name: 'distributor_id', type: 'uuid', nullable: true })
  distributorId!: string | null;

  @ManyToOne(() => Distributor, { onDelete: 'RESTRICT', nullable: true })
  @JoinColumn({
    name: 'distributor_id',
    foreignKeyConstraintName: 'FK_platform_technical_setting_empresa',
  })
  distributor?: Distributor | null;

  @Column({ name: 'value', type: 'integer', nullable: true })
  value!: number | null;

  @Column({ name: 'reason', type: 'varchar', length: 500 })
  reason!: string;

  @Column({ name: 'updated_by_user_id', type: 'uuid', nullable: true })
  updatedByUserId!: string | null;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({
    name: 'updated_by_user_id',
    foreignKeyConstraintName: 'FK_platform_technical_setting_autor',
  })
  updatedBy?: User | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
