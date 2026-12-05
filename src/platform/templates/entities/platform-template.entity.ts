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
import { User } from '../../../users/entities/user.entity';

/** Qué siembra una plantilla en el alta guiada. */
export enum PlatformTemplateKind {
  CATALOG = 'catalog',
  COVERAGE_ZONES = 'coverage_zones',
  PROCESS_PARAMS = 'process_params',
}

export const CHECK_TIPO_DE_PLANTILLA = `"kind" IN ('catalog', 'coverage_zones', 'process_params')`;
/** El mismo largo que pide el DTO (2 a 80, sin contar espacios de las puntas). */
export const CHECK_NOMBRE_DE_PLANTILLA = `char_length(btrim("name")) BETWEEN 2 AND 80`;
export const CHECK_REGION_DE_PLANTILLA = `"region" IS NULL OR char_length(btrim("region")) BETWEEN 2 AND 80`;
/** El contenido es un objeto: su forma por tipo la valida el back antes de guardar. */
export const CHECK_CONTENIDO_DE_PLANTILLA = `COALESCE(jsonb_typeof("payload") = 'object', false)`;

/**
 * Plantilla de la plataforma (DISENO-PLATAFORMA-ORIXTECH §3.3 y §4.5): un
 * catálogo, un juego de zonas de cobertura o los parámetros de los procesos
 * que el alta guiada **copia** a la empresa nueva. No hay referencia viva: la
 * empresa edita sus filas sin tocar la plantilla, y editar la plantilla no
 * cambia a ninguna empresa. `version` sube con cada cambio; el alta guarda
 * cuál usó.
 *
 * El nombre es único por tipo entre las vigentes, sin distinguir mayúsculas
 * (`UQ_platform_template_nombre_vigente`, índice funcional de la migración).
 */
@Entity('platform_template')
@Index('UQ_platform_template_nombre_vigente', { synchronize: false })
@Check('CHK_platform_template_tipo', CHECK_TIPO_DE_PLANTILLA)
@Check('CHK_platform_template_nombre', CHECK_NOMBRE_DE_PLANTILLA)
@Check('CHK_platform_template_region', CHECK_REGION_DE_PLANTILLA)
@Check('CHK_platform_template_version', `"version" >= 1`)
@Check('CHK_platform_template_contenido', CHECK_CONTENIDO_DE_PLANTILLA)
export class PlatformTemplate {
  @PrimaryGeneratedColumn('uuid', {
    name: 'template_id',
    primaryKeyConstraintName: 'PK_platform_template',
  })
  templateId!: string;

  @Column({ name: 'kind', type: 'varchar', length: 20 })
  kind!: PlatformTemplateKind;

  @Column({ name: 'name', type: 'varchar', length: 80 })
  name!: string;

  /** Ciudad o provincia para la que se armó; sólo orienta al elegirla. */
  @Column({ name: 'region', type: 'varchar', length: 80, nullable: true })
  region!: string | null;

  @Column({ name: 'version', type: 'integer', default: 1 })
  version!: number;

  @Column({ name: 'payload', type: 'jsonb' })
  payload!: Record<string, unknown>;

  @Column({ name: 'is_active', type: 'boolean', default: true })
  isActive!: boolean;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'created_by',
    foreignKeyConstraintName: 'FK_platform_template_created_by',
  })
  createdByUser?: User | null;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'updated_by',
    foreignKeyConstraintName: 'FK_platform_template_updated_by',
  })
  updatedByUser?: User | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @DeleteDateColumn({ name: 'deleted_at', type: 'timestamptz', nullable: true })
  deletedAt!: Date | null;
}
