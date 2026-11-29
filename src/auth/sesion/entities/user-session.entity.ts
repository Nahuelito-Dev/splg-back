import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from '../../../users/entities/user.entity';
import { RequestSource } from '../../enum/request-source.enum';

/** Por qué se cerró una sesión. */
export enum MotivoDeCierreDeSesion {
  /** El usuario salió de ese dispositivo. */
  LOGOUT = 'logout',
  /** El usuario salió de todos sus dispositivos (`revokeAll`). */
  LOGOUT_ALL = 'logout_all',
  /** Pasaron 30 días sin uso. */
  EXPIRED = 'expired',
  /** Bloquearon la cuenta. */
  BLOCKED = 'blocked',
  /** Dieron de baja la cuenta (propia o ajena). */
  REMOVED = 'removed',
  /** Le cambiaron la contraseña a la cuenta (otro usuario, desde el panel). */
  PASSWORD_CHANGED = 'password_changed',
  /** Dieron de baja la distribuidora del admin o del chofer. */
  COMPANY_REMOVED = 'company_removed',
  /** La cuenta ingresó en otro navegador o dispositivo (sesión única). */
  REPLACED = 'replaced',
}

/**
 * La sesión de un usuario en un dispositivo: una fila por dispositivo, que se
 * reusa en cada ingreso mientras esté abierta. El dispositivo es el
 * `device_id` que manda el cliente; si no manda ninguno queda vacío y la
 * sesión es una por usuario y origen (`client_source`).
 *
 * El índice único parcial garantiza una sola sesión abierta por dispositivo.
 * No entra en la auditoría de datos (ver `TABLAS_EXCLUIDAS`): el hecho queda
 * en la auditoría de sesión, con `Ingreso` y `Salida`.
 */
@Index('UQ_user_session_abierta', ['userId', 'clientSource', 'deviceId'], {
  unique: true,
  where: '"closed_at" IS NULL',
})
@Index('IDX_user_session_usuario', ['userId'])
@Index('IDX_user_session_vencimiento', ['expiresAt'], {
  where: '"closed_at" IS NULL',
})
@Check(
  'CHK_user_session_origen',
  `"client_source" IN ('panel-app', 'customer-app', 'delivery-app')`,
)
@Check(
  'CHK_user_session_cierre',
  `("closed_at" IS NULL) = ("close_reason" IS NULL)`,
)
@Check(
  'CHK_user_session_motivo',
  `"close_reason" IS NULL OR "close_reason" IN ('logout', 'logout_all', 'expired', 'blocked', 'removed', 'password_changed', 'company_removed', 'replaced')`,
)
@Check('CHK_user_session_vigencia', `"expires_at" > "last_seen_at"`)
@Entity('user_session')
export class UserSession {
  @PrimaryGeneratedColumn('uuid', {
    name: 'session_id',
    primaryKeyConstraintName: 'PK_user_session',
  })
  sessionId!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'user_id',
    foreignKeyConstraintName: 'FK_user_session_usuario',
  })
  user?: User;

  @Column({ name: 'client_source', type: 'varchar', length: 20 })
  clientSource!: RequestSource;

  @Column({ name: 'device_id', type: 'varchar', length: 128, default: '' })
  deviceId!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  /** Último uso. Se mueve como mucho cada 5 minutos. */
  @Column({ name: 'last_seen_at', type: 'timestamptz' })
  lastSeenAt!: Date;

  /** `last_seen_at` + 30 días: pasado ese momento la sesión no se reusa. */
  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  /**
   * Cuándo inició sesión en Firebase el token del último ingreso
   * (`auth_time`). Un token con un `auth_time` más nuevo es otro inicio de
   * sesión: se asienta otro `Ingreso`.
   */
  @Column({ name: 'auth_time', type: 'timestamptz', nullable: true })
  authTime!: Date | null;

  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true })
  closedAt!: Date | null;

  @Column({ name: 'close_reason', type: 'varchar', length: 20, nullable: true })
  closeReason!: MotivoDeCierreDeSesion | null;

  @Column({ type: 'varchar', length: 45, nullable: true })
  ip!: string | null;

  @Column({ name: 'user_agent', type: 'varchar', length: 255, nullable: true })
  userAgent!: string | null;
}
