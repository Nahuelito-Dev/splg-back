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

/**
 * El veto de una distribuidora a un cliente: el cliente no puede operar con
 * ella (sí con las demás empresas ni con el catálogo público). Una fila por
 * veto; levantarlo es borrado lógico (`liftedAt`), no se borra: queda quién lo
 * puso, cuándo y por qué, y quién lo levantó. Sólo puede haber un veto vigente
 * por cliente y empresa (`UQ_customer_veto_vigente`); si se veta de nuevo
 * después de levantarlo, nace otra fila.
 */
@Index('UQ_customer_veto_vigente', ['userId', 'distributorId'], {
  unique: true,
  where: '"lifted_at" IS NULL',
})
@Index('IDX_customer_veto_distributor', ['distributorId'])
@Check('CHK_customer_veto_motivo', `btrim("reason") <> ''`)
@Check(
  'CHK_customer_veto_levantado',
  `"lifted_by_user_id" IS NULL OR "lifted_at" IS NOT NULL`,
)
@Entity('customer_veto')
export class CustomerVeto {
  @PrimaryGeneratedColumn('uuid', {
    name: 'veto_id',
    primaryKeyConstraintName: 'PK_customer_veto',
  })
  vetoId!: string;

  /** La cuenta del cliente vetado. */
  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @ManyToOne(() => User, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'user_id',
    foreignKeyConstraintName: 'FK_customer_veto_user',
  })
  user?: User;

  @Column({ name: 'distributor_id', type: 'uuid' })
  distributorId!: string;

  @ManyToOne(() => Distributor, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'distributor_id',
    foreignKeyConstraintName: 'FK_customer_veto_distributor',
  })
  distributor?: Distributor;

  @Column({ name: 'reason', type: 'varchar', length: 500 })
  reason!: string;

  /** Quién lo puso; null si esa cuenta ya no existe. */
  @Column({ name: 'vetoed_by_user_id', type: 'uuid', nullable: true })
  vetoedByUserId!: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'vetoed_by_user_id',
    foreignKeyConstraintName: 'FK_customer_veto_vetoed_by',
  })
  vetoedBy?: User | null;

  @CreateDateColumn({ name: 'vetoed_at', type: 'timestamptz' })
  vetoedAt!: Date;

  /** Cuándo se levantó; null mientras el veto está vigente. */
  @Column({ name: 'lifted_at', type: 'timestamptz', nullable: true })
  liftedAt!: Date | null;

  @Column({ name: 'lifted_by_user_id', type: 'uuid', nullable: true })
  liftedByUserId!: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'lifted_by_user_id',
    foreignKeyConstraintName: 'FK_customer_veto_lifted_by',
  })
  liftedBy?: User | null;
}
