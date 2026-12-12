import type { Type } from '@nestjs/common';
import type {
  Columna,
  ConsultaDeExporte,
  DefinicionDeFuente,
  FuenteDeExporte,
  Pagina,
} from '../export.types';
import { auditContext } from '../../audit/data/audit-context';
import { enmascararDatos } from '../../support/masking/datos-sensibles';
import { crearValidationPipe } from '../../common/validation/validation-pipe';

const ANCHO_POR_TIPO = {
  texto: 28,
  codigo: 18,
  entero: 12,
  decimal: 14,
  moneda: 16,
  fecha: 13,
  fechaHora: 18,
  booleano: 8,
} as const;

/** Mismo criterio de validación que el resto de la API: sólo los filtros del listado. */
const validador = crearValidationPipe();

/** El exporte baja todo: la paginación la maneja el back, no el cliente. */
const CLAVES_DE_PAGINACION = ['limit', 'offset', 'page'] as const;

export function sinPaginacion(
  filtros: Record<string, unknown>,
): Record<string, unknown> {
  const resto = { ...filtros };
  for (const clave of CLAVES_DE_PAGINACION) delete resto[clave];
  return resto;
}

async function validarFiltros<Q extends object>(
  clase: Type<Q>,
  filtros: Record<string, unknown>,
): Promise<Q> {
  const validado: unknown = await validador.transform(sinPaginacion(filtros), {
    type: 'query',
    metatype: clase,
  });
  if (!(validado instanceof clase)) {
    throw new TypeError(`Los filtros no se convirtieron a ${clase.name}`);
  }
  return validado;
}

/**
 * Convierte la definición tipada de un recurso en una fuente uniforme. Los
 * filtros se validan contra el mismo DTO de consulta que el listado, así el
 * exporte respeta exactamente sus reglas.
 */
export function fuente<Q extends object, F>(
  def: DefinicionDeFuente<Q, F>,
): FuenteDeExporte {
  return {
    recurso: def.recurso,
    descripcion: def.descripcion,
    encabezados: def.columnas.map((c: Columna<F>) => ({
      titulo: c.titulo,
      tipo: c.tipo,
      ancho: c.ancho ?? ANCHO_POR_TIPO[c.tipo],
    })),
    preparar: async (
      filtros,
      distribuidoraId,
      version = '3',
    ): Promise<ConsultaDeExporte> => {
      const dto = version === '2' && def.queryV2 ? def.queryV2 : def.query;
      const query = await validarFiltros(dto, filtros);
      const paginar = def.paginar;
      // Modo soporte: el archivo se escribe directo en la respuesta, así que no
      // pasa por `SupportMaskingInterceptor`. Se ocultan las mismas claves, en
      // la fila y antes de calcular las columnas.
      const soporte = auditContext.getStore()?.soporte;
      const conDatosPersonales =
        soporte?.alcance.includes('personal_data') ?? true;
      return {
        paginada: paginar !== undefined,
        leer: async (desde, lote) => {
          if (paginar) {
            const pagina: Pagina = {
              limit: lote,
              offset: desde,
              page: Math.floor(desde / lote) + 1,
            };
            paginar(query, pagina);
          }
          const { filas, total } = await def.leer(query, distribuidoraId);
          return {
            filas: filas
              .map((fila) =>
                soporte ? enmascararDatos(fila, { conDatosPersonales }) : fila,
              )
              .map((fila) => def.columnas.map((c) => c.valor(fila))),
            total,
          };
        },
      };
    },
  };
}

/** Filtros de un listado que no filtra por nada: cualquier parámetro es un error. */
export class SinFiltros {}

/** Para listados con `limit` y `offset`. */
export const porOffset = (
  query: { limit?: number; offset?: number },
  p: Pagina,
): void => {
  query.limit = p.limit;
  query.offset = p.offset;
};

/** Para listados con `limit` y `page`. */
export const porPagina = (
  query: { limit?: number; page?: number },
  p: Pagina,
): void => {
  query.limit = p.limit;
  query.page = p.page;
};
