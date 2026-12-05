import { ApiProperty, PickType } from '@nestjs/swagger';
import { plainToInstance, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  validate,
  ValidateNested,
  type ValidationError,
} from 'class-validator';
import { traducirMensajeSuelto } from '../../common/validation/traducir-validacion';
import { CreateCoverageZoneDto } from '../../coverage-zone/dto/create-coverage-zone.dto';
import {
  ESQUEMAS,
  esProcesoAutomatico,
  validarParametros,
  type ProcesoAutomatico,
} from '../../distributor/process-config';
import { CreateGasCylinderDto } from '../../gascylinder/dto/create-gascylinder.dto';
import { PlatformTemplateKind } from './entities/platform-template.entity';

export const MAXIMO_DE_PRODUCTOS = 50;
export const MAXIMO_DE_ZONAS = 30;

/**
 * Un producto de una plantilla de catálogo: los mismos campos (y las mismas
 * reglas) del alta de una garrafa, sin stock ni promociones. El precio es el
 * sugerido; la empresa lo cambia después y el stock arranca en 0.
 */
export class CatalogTemplateItemDto extends PickType(CreateGasCylinderDto, [
  'type',
  'weight',
  'price',
  'container_price',
  'description',
] as const) {}

export class CatalogTemplatePayloadDto {
  @ApiProperty({
    type: [CatalogTemplateItemDto],
    minItems: 1,
    maxItems: MAXIMO_DE_PRODUCTOS,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAXIMO_DE_PRODUCTOS)
  @ValidateNested({ each: true })
  @Type(() => CatalogTemplateItemDto)
  items!: CatalogTemplateItemDto[];
}

/**
 * Una zona de una plantilla: nombre y polígono (más etiqueta y color), con las
 * reglas del alta de una zona. El recargo y la vigencia los completa la empresa.
 */
export class ZoneTemplateItemDto extends PickType(CreateCoverageZoneDto, [
  'name',
  'polygon',
  'label',
  'color',
] as const) {}

export class CoverageZonesTemplatePayloadDto {
  @ApiProperty({
    type: [ZoneTemplateItemDto],
    minItems: 1,
    maxItems: MAXIMO_DE_ZONAS,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAXIMO_DE_ZONAS)
  @ValidateNested({ each: true })
  @Type(() => ZoneTemplateItemDto)
  zones!: ZoneTemplateItemDto[];
}

/** Parámetros por proceso automático, con el esquema de cada uno (`ESQUEMAS`). */
export interface ProcessParamsTemplatePayload {
  processes: Partial<Record<ProcesoAutomatico, Record<string, number>>>;
}

export type ContenidoDePlantilla =
  | CatalogTemplatePayloadDto
  | CoverageZonesTemplatePayloadDto
  | ProcessParamsTemplatePayload;

export interface ContenidoValidado {
  /** Vacío si el contenido es válido; si no, un texto por campo. */
  errores: string[];
  /** El contenido normalizado (sólo con los campos conocidos). */
  contenido: Record<string, unknown>;
}

const OPCIONES = {
  whitelist: true,
  forbidNonWhitelisted: true,
  forbidUnknownValues: true,
} as const;

/** `payload.items[0].price: …`, un texto por regla que no se cumple. */
function aplanar(errores: ValidationError[], ruta: string): string[] {
  return errores.flatMap((e) => {
    const campo = /^\d+$/.test(e.property)
      ? `${ruta}[${e.property}]`
      : `${ruta}.${e.property}`;
    return [
      ...Object.entries(e.constraints ?? {}).map(([regla, m]) =>
        regla === 'whitelistValidation'
          ? `${campo}: el campo no corresponde`
          : `${campo}: ${traducirMensajeSuelto(m) ?? m}`,
      ),
      ...aplanar(e.children ?? [], campo),
    ];
  });
}

const esObjeto = (valor: unknown): valor is Record<string, unknown> =>
  typeof valor === 'object' && valor !== null && !Array.isArray(valor);

/** Los nombres que se repiten sin distinguir mayúsculas ni espacios de las puntas. */
function repetidos(nombres: unknown[]): string[] {
  const vistos = new Set<string>();
  const dobles = new Set<string>();
  for (const nombre of nombres) {
    if (typeof nombre !== 'string') continue;
    const clave = nombre.trim().toLowerCase();
    if (vistos.has(clave)) dobles.add(nombre.trim());
    vistos.add(clave);
  }
  return [...dobles];
}

async function validarConClase<T extends object>(
  Clase: new () => T,
  payload: Record<string, unknown>,
  lista: 'items' | 'zones',
  clave: 'type' | 'name',
  queEs: string,
): Promise<ContenidoValidado> {
  const instancia = plainToInstance(Clase, payload);
  const errores = aplanar(await validate(instancia, OPCIONES), 'payload');
  const filas = payload[lista];
  if (Array.isArray(filas)) {
    const nombres = filas.map((f: unknown) =>
      esObjeto(f) ? f[clave] : undefined,
    );
    for (const nombre of repetidos(nombres)) {
      errores.push(`payload.${lista}: ${queEs} «${nombre}» está repetido`);
    }
  }
  return {
    errores,
    contenido: JSON.parse(JSON.stringify(instancia)) as Record<string, unknown>,
  };
}

function validarProcesos(payload: Record<string, unknown>): ContenidoValidado {
  const procesos = payload.processes;
  const sobrantes = Object.keys(payload).filter((k) => k !== 'processes');
  const errores = sobrantes.map((k) => `payload.${k}: el campo no corresponde`);
  if (!esObjeto(procesos) || Object.keys(procesos).length === 0) {
    errores.push(
      'payload.processes: indicá al menos un proceso con sus parámetros',
    );
    return { errores, contenido: { processes: {} } };
  }
  const contenido: Record<string, unknown> = {};
  for (const [proceso, parametros] of Object.entries(procesos)) {
    if (!esProcesoAutomatico(proceso)) {
      errores.push(
        `payload.processes.${proceso}: no es un proceso automático configurable`,
      );
      continue;
    }
    errores.push(
      ...validarParametros(ESQUEMAS[proceso], parametros).map(
        (e) => `payload.processes.${proceso}: ${e}`,
      ),
    );
    contenido[proceso] = parametros;
  }
  return { errores, contenido: { processes: contenido } };
}

/**
 * Valida el contenido de una plantilla con las reglas del recurso que va a
 * crear (el DTO del alta de garrafas, el de zonas o el esquema de cada
 * proceso): lo que se guarda siempre se puede aplicar.
 */
export function validarContenido(
  kind: PlatformTemplateKind,
  payload: unknown,
): Promise<ContenidoValidado> {
  if (!esObjeto(payload)) {
    return Promise.resolve({
      errores: ['payload: tiene que ser un objeto'],
      contenido: {},
    });
  }
  switch (kind) {
    case PlatformTemplateKind.CATALOG:
      return validarConClase(
        CatalogTemplatePayloadDto,
        payload,
        'items',
        'type',
        'el producto',
      );
    case PlatformTemplateKind.COVERAGE_ZONES:
      return validarConClase(
        CoverageZonesTemplatePayloadDto,
        payload,
        'zones',
        'name',
        'la zona',
      );
    case PlatformTemplateKind.PROCESS_PARAMS:
      return Promise.resolve(validarProcesos(payload));
  }
}
