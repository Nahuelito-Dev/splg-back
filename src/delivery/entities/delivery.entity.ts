import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  OneToOne,
  ManyToOne,
  JoinColumn,
  CreateDateColumn,
  DeleteDateColumn,
  Index,
  Point,
  Check,
  Unique,
} from 'typeorm';
import { columnNumericTransformer } from '../../common/transformers/column-numeric.transformer';
import { User } from '../../users/entities/user.entity';
import { Distributor } from '../../distributor/entities/distributor.entity';

@Check(
  'CHK_delivery_calificacion',
  `"calification" IS NULL OR "calification" BETWEEN 0 AND 5`,
)
@Unique('UQ_delivery_id_distribuidora', ['deliveryId', 'distributorId'])
@Entity('delivery')
export class Delivery {
  @PrimaryGeneratedColumn('uuid', { name: 'delivery_id' })
  deliveryId!: string;

  /** Distribuidora para la que trabaja el chofer. Nullable hasta backfill. */
  @Index()
  @ManyToOne(() => Distributor, { nullable: false })
  @JoinColumn({ name: 'distributor_id' })
  distributor?: Distributor;

  @Column({
    name: 'distributor_id',
    type: 'uuid',
    nullable: false,
  })
  distributorId!: string;

  @OneToOne(() => User, (user) => user.delivery, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'user_id' })
  user!: User;

  // Indexado: el radar/dispatch y varios findOne buscan al chofer por user_id.
  @Index()
  @Column({
    name: 'user_id',
    type: 'uuid',
  })
  userId!: string;

  @Column({ type: 'double precision', nullable: true })
  calification?: number;

  /** Última ubicación conocida (antes texto "lat,lng" en latLng). */
  @Index({ spatial: true })
  @Column({
    type: 'geometry',
    spatialFeatureType: 'Point',
    srid: 4326,
    nullable: true,
  })
  location!: Point | null;

  @Column({
    name: 'actual_location',
    type: 'text',
    nullable: true,
  })
  actualLocation?: string;

  @Column({ type: 'real', nullable: true })
  cancelledCharge?: number;

  @Column({ type: 'boolean', default: false })
  validated!: boolean;

  /**
   * Habilitación ADMINISTRATIVA: la pone/saca un admin con
   * `PATCH /delivery/:id/status`. Un chofer deshabilitado no puede ponerse en
   * línea aunque lo intente desde su app.
   *
   * Es independiente de la presencia del chofer (ver `isAvailable`): un chofer
   * deshabilitado no puede "conectarse" desde su app ni volver a recibir
   * pedidos.
   */
  @Column({ type: 'boolean', default: true })
  isEnabled!: boolean;

  /**
   * Presencia: true mientras el chofer está "en línea" en su app
   * (`PATCH /delivery/user/:userId/availability`). Sale de línea al
   * desconectarse, al deshabilitarlo un admin, o al cerrar la app (el gateway
   * de sockets lo saca del radar al desconectar).
   */
  @Column({ type: 'boolean', default: false })
  isAvailable!: boolean;

  /** Token FCM del dispositivo del chofer, para push de ofertas/estado. */
  @Column({
    name: 'notification_token',
    type: 'text',
    nullable: true,
  })
  notificationToken?: string;

  @Column({
    type: 'decimal',
    precision: 12,
    scale: 2,
    transformer: columnNumericTransformer,
    default: 0,
  })
  balance!: number;

  @CreateDateColumn({ type: 'timestamptz', nullable: true })
  createdAt?: Date;

  @DeleteDateColumn({ type: 'timestamptz', nullable: true })
  deletedAt?: Date;
}
