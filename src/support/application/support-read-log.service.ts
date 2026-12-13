import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { Request } from 'express';
import { DataSource } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { SupportAccess } from '../entities/support-access.entity';
import { auditContext } from '../../audit/data/audit-context';

/** Lo que hace falta del `info` de GraphQL para distinguir cada campo pedido. */
export interface CampoGraphql {
  fieldName?: string;
  /** `key` es el alias si lo hay: el mismo campo pedido dos veces son dos lecturas. */
  path?: { key: string | number };
}

type RespuestaConItems = { items?: unknown; data?: unknown };

/** Persiste el rastro de una lectura de soporte sin participar de su transacción de sólo lectura. */
@Injectable()
export class SupportReadLogService {
  private readonly logger = new Logger(SupportReadLogService.name);

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  registrar(
    request: Request,
    statusCode: number,
    response?: unknown,
    graphql?: CampoGraphql,
    entregaArchivo = false,
  ): void {
    const sesion = request.supportSession;
    if (!sesion) return;
    const campoGraphql = graphql?.fieldName;
    const clave = String(graphql?.path?.key ?? campoGraphql ?? '');
    const asentados = (request.supportReadLogged ??= new Set<string>());
    if (asentados.has(clave)) return;
    asentados.add(clave);
    const userId = request.user?.user_id;
    if (!userId) {
      // `user_id` es obligatorio en la tabla: sin usuario no hay fila posible, y
      // una lectura de soporte sin rastro es un error que se tiene que ver.
      this.logger.error(
        `Lectura de soporte ${sesion.id} sin usuario en el request: no se pudo registrar`,
      );
      return;
    }
    // En GraphQL la ruta de Express no es la del endpoint (queda `/`).
    const path = (
      campoGraphql
        ? (request.originalUrl ?? request.url ?? '/api/graphql').split('?')[0]
        : patronDeRuta(request)
    ).slice(0, 255);
    const recurso = (campoGraphql ?? recursoDe(path)).slice(0, 60);
    const items = itemsDe(response);
    // Fuera del contexto del request (`auditContext.exit`): ahí todo es sólo
    // lectura y `ActorEnLaBase` rechazaría el insert (riesgo R2). No se espera
    // la promesa: un fallo de la bitácora nunca cambia la respuesta.
    const fila: QueryDeepPartialEntity<SupportAccess> = {
      supportSessionId: sesion.id,
      distributorId: sesion.distributorId,
      userId,
      httpMethod: request.method.slice(0, 10),
      path,
      resource: recurso,
      resourceId: idDelRecurso(request.params),
      query: depurarQuery(request.query),
      statusCode,
      items,
      // Un PDF sale como es: lo habilita el alcance `files`, no se enmascara.
      masked:
        statusCode < 400 &&
        !entregaArchivo &&
        !sesion.scope.includes('personal_data'),
      ip: ipDe(request),
    };
    void this.guardar(fila, sesion.id);
    // Los archivos que se entregaron junto con la respuesta (fotos de un
    // listado, un adjunto) son otra lectura: queda cuántos fueron.
    const soporte = auditContext.getStore()?.soporte;
    if (soporte?.archivos) {
      void this.guardar(
        { ...fila, resource: 'file', items: soporte.archivos, masked: false },
        sesion.id,
      );
      soporte.archivos = 0;
    }
  }

  /**
   * Si la fila completa no entra, se reintenta sin nada que dependa del pedido:
   * un dato raro no puede dejar una lectura sin rastro. Nunca rechaza.
   */
  private async guardar(
    fila: QueryDeepPartialEntity<SupportAccess>,
    sesionId: string,
  ): Promise<void> {
    try {
      await this.insertar(fila);
    } catch (error: unknown) {
      this.logger.warn(
        `La lectura de soporte ${sesionId} se guarda sin detalle: ${mensajeDe(error)}`,
      );
      try {
        await this.insertar({
          ...fila,
          resourceId: null,
          query: null,
          ip: null,
        });
      } catch (otro: unknown) {
        this.logger.error(
          `No se pudo registrar la lectura de soporte ${sesionId}: ${mensajeDe(otro)}`,
        );
      }
    }
  }

  private insertar(fila: QueryDeepPartialEntity<SupportAccess>) {
    return auditContext.exit(() =>
      this.dataSource.getRepository(SupportAccess).insert(fila),
    );
  }
}

function mensajeDe(error: unknown): string {
  return error instanceof Error ? error.message : 'error desconocido';
}

/**
 * Claves de la query que no llevan datos de personas (paginado, orden, fechas,
 * estados): se guardan tal cual. Cualquier otra (`email`, `phone`, `name`,
 * `term`, `q`…) puede traer un dato personal: se guarda sólo cuánto medía.
 */
const CLAVES_SIN_DATOS_PERSONALES = new Set([
  'page',
  'limit',
  'offset',
  'pageSize',
  'sort',
  'sortBy',
  'order',
  'orderBy',
  'direction',
  'status',
  'state',
  'type',
  'kind',
  'tab',
  'view',
  'period',
  'granularity',
  'groupBy',
  'from',
  'to',
  'since',
  'until',
  'dateFrom',
  'dateTo',
  'awaiting',
  'active',
  'includeDeleted',
]);

/**
 * Aunque la clave sea inofensiva, el valor también tiene que parecerlo: un id,
 * una fecha, un número corto o una palabra (`open`, `createdAt`). Nada con `@`,
 * espacios ni seis dígitos, juntos o separados (teléfono, DNI, CUIT).
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FECHA =
  /^(19|20)\d{2}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const pareceUnDocumentoOTelefono = (texto: string): boolean =>
  texto.replace(/\D/g, '').length >= 6;
function valorSinDatosPersonales(valor: string): boolean {
  if (UUID.test(valor) || FECHA.test(valor)) return true;
  return (
    /^[A-Za-z0-9_.:+-]{1,40}$/.test(valor) && !pareceUnDocumentoOTelefono(valor)
  );
}

/**
 * El nombre del filtro también lo escribe quien pide: uno que no parece un
 * nombre de campo podría traer un dato personal o un carácter que `jsonb` no
 * acepta (`\u0000`) y hacer fallar el insert.
 */
const MAXIMO_DE_FILTROS = 30;
const CLAVE_ILEGIBLE = '(filtro sin nombre válido)';
function claveSegura(clave: string): string {
  return /^[A-Za-z0-9_.[\]-]{1,60}$/.test(clave) &&
    !pareceUnDocumentoOTelefono(clave)
    ? clave
    : CLAVE_ILEGIBLE;
}

export function depurarQuery(
  query: Record<string, unknown>,
): Record<string, string | string[]> | null {
  const limpia: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(query ?? {}).slice(
    0,
    MAXIMO_DE_FILTROS,
  )) {
    const texto =
      typeof value === 'string' ||
      (Array.isArray(value) && value.every((v) => typeof v === 'string'))
        ? value
        : null;
    if (
      texto !== null &&
      CLAVES_SIN_DATOS_PERSONALES.has(key) &&
      (Array.isArray(texto) ? texto : [texto]).every(valorSinDatosPersonales)
    ) {
      limpia[key] = texto;
      continue;
    }
    const largo =
      texto === null
        ? null
        : Array.isArray(texto)
          ? texto.join('').length
          : texto.length;
    limpia[claveSegura(key)] =
      largo === null ? '(filtro compuesto)' : `(filtro, ${largo} caracteres)`;
  }
  return Object.keys(limpia).length === 0 ? null : limpia;
}

export function patronDeRuta(request: Request): string {
  const ruta: unknown = request.route;
  if (
    typeof ruta === 'object' &&
    ruta !== null &&
    'path' in ruta &&
    typeof ruta.path === 'string'
  )
    return ruta.path;
  return request.path;
}

function recursoDe(path: string): string {
  const segmentos = path.split('/').filter(Boolean);
  let i = segmentos[0] === 'api' ? 1 : 0;
  if (/^v\d+$/.test(segmentos[i] ?? '')) i += 1;
  return (segmentos[i] ?? 'raiz').slice(0, 60);
}

/**
 * El id del recurso: el `:id` (o el primer parámetro que sea un UUID) o el
 * nombre del proceso. Ningún otro parámetro se guarda: hay rutas que llevan un
 * dato personal en el camino (`/users/email/:email`, `/users/phone/:phoneNumber`).
 */
function idDelRecurso(params: Record<string, string>): string | null {
  const candidatos = [params?.id, ...Object.values(params ?? {})];
  const uuid = candidatos.find((v) => typeof v === 'string' && UUID.test(v));
  if (uuid) return uuid;
  const proceso = params?.process;
  return proceso && /^[a-z_]{1,64}$/.test(proceso) ? proceso : null;
}

function ipDe(request: Request): string | null {
  return typeof request.ip === 'string' && request.ip
    ? request.ip.slice(0, 45)
    : null;
}

function itemsDe(response: unknown): number | null {
  if (Array.isArray(response)) return response.length;
  if (!response || typeof response !== 'object') return null;
  const data = response as RespuestaConItems;
  if (Array.isArray(data.items)) return data.items.length;
  if (Array.isArray(data.data)) return data.data.length;
  // Listados con su propia clave (`orders`, `vehicles`…): si hay un solo arreglo, es ése.
  const arreglos = Object.values(response).filter(Array.isArray);
  return arreglos.length === 1 ? (arreglos[0] as unknown[]).length : null;
}
