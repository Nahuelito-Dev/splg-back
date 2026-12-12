import { readdirSync, statSync } from 'fs';
import { join } from 'path';
import { RequestMethod, Type } from '@nestjs/common';
import {
  METHOD_METADATA,
  PATH_METADATA,
  VERSION_METADATA,
} from '@nestjs/common/constants';

interface Ruta {
  metodo: string;
  segmentos: string[];
  handler: string;
  controller: Type;
  orden: number;
}

const SRC = join(__dirname, '..', '..');

function archivos(dir: string, sufijo: RegExp): string[] {
  return readdirSync(dir).flatMap((nombre) => {
    const ruta = join(dir, nombre);
    if (statSync(ruta).isDirectory()) return archivos(ruta, sufijo);
    return sufijo.test(ruta) ? [ruta] : [];
  });
}

const exportados = (archivo: string): Type[] =>
  Object.values(jest.requireActual<Record<string, unknown>>(archivo)).filter(
    (v): v is Type => typeof v === 'function',
  );

const camino = (v: unknown): string =>
  typeof v === 'string'
    ? v
    : Array.isArray(v) && typeof v[0] === 'string'
      ? v[0]
      : '';

function rutasDeLaV3(): Ruta[] {
  const rutas: Ruta[] = [];
  for (const archivo of archivos(SRC, /\.controllers?\.ts$/)) {
    for (const controller of exportados(archivo)) {
      const base: unknown = Reflect.getMetadata(PATH_METADATA, controller);
      if (base === undefined) continue;
      const proto = controller.prototype as Record<string, unknown>;
      const nombres: string[] = [];
      for (
        let actual: object = proto;
        actual !== Object.prototype;
        actual = Object.getPrototypeOf(actual) as object
      ) {
        nombres.push(
          ...Object.getOwnPropertyNames(actual).filter(
            (n) => n !== 'constructor' && !nombres.includes(n),
          ),
        );
      }
      nombres.forEach((nombre, orden) => {
        const handler = proto[nombre];
        if (typeof handler !== 'function') return;
        const metodo: unknown = Reflect.getMetadata(METHOD_METADATA, handler);
        if (metodo === undefined) return;
        const version: unknown =
          Reflect.getMetadata(VERSION_METADATA, handler) ??
          Reflect.getMetadata(VERSION_METADATA, controller);
        if (![version].flat().includes('3')) return;
        const subruta: unknown = Reflect.getMetadata(PATH_METADATA, handler);
        rutas.push({
          metodo: RequestMethod[metodo as RequestMethod],
          segmentos: `${camino(base)}/${camino(subruta)}`
            .split('/')
            .filter(Boolean),
          handler: `${controller.name}.${nombre}`,
          controller,
          orden,
        });
      });
    }
  }
  return rutas;
}

/** Los controllers de cada módulo, en el orden en que Nest los registra. */
function registro(): Type[][] {
  return archivos(SRC, /\.module\.ts$/)
    .filter((archivo) => !archivo.endsWith('app.module.ts'))
    .flatMap(exportados)
    .map(
      (modulo) =>
        (Reflect.getMetadata('controllers', modulo) as Type[] | undefined) ??
        [],
    );
}

const esParametro = (s: string): boolean => s.startsWith(':');

const forma = (r: Ruta): string =>
  `${r.metodo} /v3/${r.segmentos.map((s) => (esParametro(s) ? ':' : s)).join('/')}`;

/** `a` atiende los pedidos que van a `b`: tiene un parámetro donde `b` es fija. */
const tapa = (a: Ruta, b: Ruta): boolean =>
  a.metodo === b.metodo &&
  a.segmentos.length === b.segmentos.length &&
  forma(a) !== forma(b) &&
  a.segmentos.every((s, i) => esParametro(s) || s === b.segmentos[i]);

describe('rutas de la v3', () => {
  const rutas = rutasDeLaV3();
  const modulos = registro();

  const seRegistraAntes = (a: Ruta, b: Ruta): boolean => {
    if (a.controller === b.controller) return a.orden < b.orden;
    const modulo = modulos.find(
      (m) => m.includes(a.controller) && m.includes(b.controller),
    );
    // Entre módulos distintos el orden no está a la vista: se da por tapada.
    if (!modulo) return true;
    return modulo.indexOf(a.controller) < modulo.indexOf(b.controller);
  };

  it('encuentra las rutas (si no, el test no prueba nada)', () => {
    expect(rutas.length).toBeGreaterThan(400);
  });

  it('cada método y camino tiene un solo handler', () => {
    const porForma = new Map<string, string[]>();
    for (const r of rutas) {
      porForma.set(forma(r), [...(porForma.get(forma(r)) ?? []), r.handler]);
    }
    expect([...porForma].filter(([, h]) => h.length > 1)).toEqual([]);
  });

  it('ninguna ruta con parámetro tapa a una fija', () => {
    const tapadas = rutas.flatMap((fija) =>
      rutas
        .filter((otra) => tapa(otra, fija) && seRegistraAntes(otra, fija))
        .map(
          (otra) => `${forma(fija)}: ${otra.handler} antes que ${fija.handler}`,
        ),
    );
    expect(tapadas).toEqual([]);
  });
});
