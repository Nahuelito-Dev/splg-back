import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CODIGOS_DE_ERROR, conCodigo } from '../../common/errors/con-codigo';
import { codigoSqlDelError } from '../../common/errors/db-exceptions';
import { errorMessage } from '../../common/errors/error-message';
import { dec } from '../../common/utils/dinero';
import { CoverageZoneService } from '../../coverage-zone/coverage-zone.service';
import {
  ESQUEMAS,
  type ProcesoAutomatico,
} from '../../distributor/process-config';
import type {
  CreatePlatformTemplateDto,
  PlatformTemplateDto,
  PlatformTemplatePreviewDto,
  PlatformTemplatesQueryDto,
  PlatformTemplatesResponseDto,
  UpdatePlatformTemplateDto,
} from './dto/platform-template.dto';
import {
  PlatformTemplate,
  PlatformTemplateKind,
} from './entities/platform-template.entity';
import {
  validarContenido,
  type CatalogTemplatePayloadDto,
  type CoverageZonesTemplatePayloadDto,
  type ProcessParamsTemplatePayload,
} from './template-payload';

/** Qué plantilla de cada tipo eligió el alta (todas opcionales). */
export interface PlantillasElegidas {
  catalog?: string;
  coverageZones?: string;
  processParams?: string;
}

const TIPO_DE_CADA_ELECCION: ReadonlyArray<
  [keyof PlantillasElegidas, PlatformTemplateKind]
> = [
  ['catalog', PlatformTemplateKind.CATALOG],
  ['coverageZones', PlatformTemplateKind.COVERAGE_ZONES],
  ['processParams', PlatformTemplateKind.PROCESS_PARAMS],
];

/** Una plantilla elegida que no se puede aplicar, con el campo del pedido. */
export interface PlantillaNoAplicable {
  field: string;
  message: string;
}

export function plantillaInvalida(mensajes: string[]): BadRequestException {
  return new BadRequestException({
    statusCode: 400,
    message: mensajes,
    error: 'Bad Request',
    code: CODIGOS_DE_ERROR.TEMPLATE_INVALID,
  });
}

function plantillaInexistente(): NotFoundException {
  return conCodigo(
    NotFoundException,
    404,
    'La plantilla no existe o está dada de baja',
    CODIGOS_DE_ERROR.TEMPLATE_NOT_FOUND,
  );
}

function nombreRepetido(): ConflictException {
  return conCodigo(
    ConflictException,
    409,
    'Ya hay una plantilla de ese tipo con ese nombre',
    CODIGOS_DE_ERROR.TEMPLATE_NAME_TAKEN,
  );
}

/** Cuántos productos, zonas o procesos trae el contenido. */
export function cantidadDeItems(
  kind: PlatformTemplateKind,
  payload: Record<string, unknown>,
): number {
  switch (kind) {
    case PlatformTemplateKind.CATALOG:
      return (payload as unknown as CatalogTemplatePayloadDto).items.length;
    case PlatformTemplateKind.COVERAGE_ZONES:
      return (payload as unknown as CoverageZonesTemplatePayloadDto).zones
        .length;
    case PlatformTemplateKind.PROCESS_PARAMS:
      return Object.keys(
        (payload as unknown as ProcessParamsTemplatePayload).processes,
      ).length;
  }
}

export function aDto(fila: PlatformTemplate): PlatformTemplateDto {
  return {
    templateId: fila.templateId,
    kind: fila.kind,
    name: fila.name,
    region: fila.region,
    version: fila.version,
    itemCount: cantidadDeItems(fila.kind, fila.payload),
    payload: fila.payload,
    isActive: fila.isActive,
    createdAt: fila.createdAt,
    updatedAt: fila.updatedAt,
  };
}

/**
 * Plantillas de la plataforma (DISENO-PLATAFORMA-ORIXTECH §3.3 y §5.4). El
 * contenido se valida con las reglas del recurso que va a crear, así que una
 * plantilla guardada siempre se puede aplicar; el alta guiada lo vuelve a
 * validar por si las reglas cambiaron después. Son de la plataforma: no llevan
 * `distributor_id` y ninguna empresa las lee.
 */
@Injectable()
export class PlatformTemplatesService {
  constructor(
    @InjectRepository(PlatformTemplate)
    private readonly plantillas: Repository<PlatformTemplate>,
    private readonly zonas: CoverageZoneService,
  ) {}

  async listar(
    query: PlatformTemplatesQueryDto,
  ): Promise<PlatformTemplatesResponseDto> {
    const [filas, total] = await this.plantillas.findAndCount({
      where: {
        ...(query.kind ? { kind: query.kind } : {}),
        ...(query.includeInactive ? {} : { isActive: true }),
      },
      order: { kind: 'ASC', name: 'ASC', templateId: 'ASC' },
      take: query.limit,
      skip: query.offset,
    });
    return {
      data: filas.map(aDto),
      total,
      limit: query.limit,
      offset: query.offset,
    };
  }

  async obtener(id: string): Promise<PlatformTemplateDto> {
    return aDto(await this.vigente(id));
  }

  async crear(
    dto: CreatePlatformTemplateDto,
    actorUserId: string,
  ): Promise<PlatformTemplateDto> {
    const payload = await this.contenidoValido(dto.kind, dto.payload);
    return aDto(
      await this.guardar(
        this.plantillas.create({
          kind: dto.kind,
          name: dto.name,
          region: dto.region ?? null,
          payload,
          isActive: dto.isActive ?? true,
          version: 1,
          createdBy: actorUserId,
          updatedBy: actorUserId,
        }),
      ),
    );
  }

  /** Cambia lo que viene y sube la versión; las empresas ya dadas de alta no cambian. */
  async modificar(
    id: string,
    dto: UpdatePlatformTemplateDto,
    actorUserId: string,
  ): Promise<PlatformTemplateDto> {
    if (Object.values(dto).every((v) => v === undefined)) {
      throw new BadRequestException('Indicá al menos un dato para modificar');
    }
    const fila = await this.vigente(id);
    if (dto.payload !== undefined) {
      fila.payload = await this.contenidoValido(fila.kind, dto.payload);
    }
    if (dto.name !== undefined) fila.name = dto.name;
    if (dto.region !== undefined) fila.region = dto.region;
    if (dto.isActive !== undefined) fila.isActive = dto.isActive;
    fila.version += 1;
    fila.updatedBy = actorUserId;
    return aDto(await this.guardar(fila));
  }

  /** Baja lógica: deja de ofrecerse; las altas que la usaron conservan su registro. */
  async darDeBaja(id: string): Promise<void> {
    await this.plantillas.softRemove(await this.vigente(id));
  }

  async vistaPrevia(id: string): Promise<PlatformTemplatePreviewDto> {
    const fila = await this.vigente(id);
    const base = {
      templateId: fila.templateId,
      kind: fila.kind,
      name: fila.name,
      version: fila.version,
      products: [],
      zones: [],
      processes: [],
    };
    switch (fila.kind) {
      case PlatformTemplateKind.CATALOG:
        return {
          ...base,
          products: (
            fila.payload as unknown as CatalogTemplatePayloadDto
          ).items.map((p) => ({
            type: p.type,
            weight: p.weight,
            price: dec(p.price).toFixed(2),
            containerPrice:
              p.container_price == null
                ? null
                : dec(p.container_price).toFixed(2),
            description: p.description ?? null,
          })),
        };
      case PlatformTemplateKind.COVERAGE_ZONES:
        return {
          ...base,
          zones: (
            fila.payload as unknown as CoverageZonesTemplatePayloadDto
          ).zones.map((z) => ({
            name: z.name,
            label: z.label ?? null,
            color: z.color ?? null,
            polygon: z.polygon,
          })),
        };
      case PlatformTemplateKind.PROCESS_PARAMS:
        return {
          ...base,
          processes: Object.entries(
            (fila.payload as unknown as ProcessParamsTemplatePayload).processes,
          ).map(([proceso, valores]) => {
            const esquema = ESQUEMAS[proceso as ProcesoAutomatico];
            return {
              process: proceso,
              title: esquema.title,
              params: esquema.fields
                .filter((c) => valores[c.key] !== undefined)
                .map((c) => ({
                  key: c.key,
                  description: c.description,
                  unit: c.unit,
                  value: valores[c.key],
                  default: c.default,
                })),
            };
          }),
        };
    }
  }

  /**
   * Las plantillas que eligió un alta, listas para copiar, o por qué no se
   * pueden aplicar: no existe, está inactiva, es de otro tipo o su contenido
   * dejó de cumplir las reglas del recurso.
   */
  async paraElAlta(elegidas: PlantillasElegidas): Promise<{
    plantillas: PlatformTemplate[];
    noAplicables: PlantillaNoAplicable[];
  }> {
    const plantillas: PlatformTemplate[] = [];
    const noAplicables: PlantillaNoAplicable[] = [];
    for (const [campo, kind] of TIPO_DE_CADA_ELECCION) {
      const id = elegidas[campo];
      if (!id) continue;
      const field = `templates.${campo}`;
      const fila = await this.plantillas.findOne({ where: { templateId: id } });
      if (!fila || !fila.isActive) {
        noAplicables.push({
          field,
          message: 'La plantilla no existe o está inactiva',
        });
        continue;
      }
      if (fila.kind !== kind) {
        noAplicables.push({
          field,
          message: 'La plantilla es de otro tipo',
        });
        continue;
      }
      const errores = await this.erroresDelContenido(kind, fila.payload);
      if (errores.length > 0) {
        noAplicables.push({
          field,
          message: `El contenido de la plantilla «${fila.name}» ya no es válido: ${errores[0]}`,
        });
        continue;
      }
      plantillas.push(fila);
    }
    return { plantillas, noAplicables };
  }

  private async vigente(id: string): Promise<PlatformTemplate> {
    const fila = await this.plantillas.findOne({ where: { templateId: id } });
    if (!fila) throw plantillaInexistente();
    return fila;
  }

  private async guardar(fila: PlatformTemplate): Promise<PlatformTemplate> {
    try {
      return await this.plantillas.save(fila);
    } catch (error) {
      if (codigoSqlDelError(error) === '23505') throw nombreRepetido();
      throw error;
    }
  }

  private async contenidoValido(
    kind: PlatformTemplateKind,
    payload: unknown,
  ): Promise<Record<string, unknown>> {
    const { errores, contenido } = await validarContenido(kind, payload);
    if (errores.length > 0) throw plantillaInvalida(errores);
    const dePoligonos = await this.erroresDePoligonos(kind, contenido);
    if (dePoligonos.length > 0) throw plantillaInvalida(dePoligonos);
    return contenido;
  }

  private async erroresDelContenido(
    kind: PlatformTemplateKind,
    payload: unknown,
  ): Promise<string[]> {
    const { errores, contenido } = await validarContenido(kind, payload);
    if (errores.length > 0) return errores;
    return this.erroresDePoligonos(kind, contenido);
  }

  /** La geometría la juzga PostGIS, igual que en el alta de una zona. */
  private async erroresDePoligonos(
    kind: PlatformTemplateKind,
    contenido: Record<string, unknown>,
  ): Promise<string[]> {
    if (kind !== PlatformTemplateKind.COVERAGE_ZONES) return [];
    const errores: string[] = [];
    const { zones } = contenido as unknown as CoverageZonesTemplatePayloadDto;
    for (const [i, zona] of zones.entries()) {
      try {
        await this.zonas.assertPoligonoValido(zona.polygon);
      } catch (error) {
        if (!(error instanceof BadRequestException)) throw error;
        errores.push(`payload.zones[${i}].polygon: ${errorMessage(error)}`);
      }
    }
    return errores;
  }
}
