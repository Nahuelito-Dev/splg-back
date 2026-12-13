import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  CATEGORIA_POR_TIPO,
  CATEGORIAS_DE_AVISO,
  categoriaDelAviso,
  contadoresVacios,
  esCategoriaDeAviso,
  tiposDeLaCategoria,
  tiposFueraDeLaOmision,
} from './categorias-de-avisos';

const RAIZ_SRC = join(__dirname, '..');

function archivosDeCodigo(dir: string): string[] {
  return readdirSync(dir).flatMap((nombre) => {
    const ruta = join(dir, nombre);
    if (statSync(ruta).isDirectory()) {
      return nombre === 'migrations' ? [] : archivosDeCodigo(ruta);
    }
    return ruta.endsWith('.ts') &&
      !ruta.endsWith('.spec.ts') &&
      !ruta.endsWith('categorias-de-avisos.ts')
      ? [ruta]
      : [];
  });
}

const TIPO = /['"`]([a-z][a-z0-9]*(?:_[a-z0-9]+)+)['"`]/g;

/**
 * Los tipos de aviso que el código emite hacia la bandeja: en los archivos que
 * piden avisos (`pedirAvisoAlAdmin` o `NotificarAdminEvent`) se leen las
 * constantes `AVISO_*`, los `kind:` y el segundo argumento de
 * `new NotificarAdminEvent(...)`.
 */
function tiposEmitidos(): Map<string, string> {
  const emitidos = new Map<string, string>();
  for (const archivo of archivosDeCodigo(RAIZ_SRC)) {
    const texto = readFileSync(archivo, 'utf8');
    if (!/notificar-admin\.event|aviso-al-admin/.test(texto)) continue;
    const anotar = (fragmento: string) => {
      for (const m of fragmento.matchAll(TIPO)) {
        emitidos.set(m[1], archivo.slice(RAIZ_SRC.length + 1));
      }
    };
    for (const m of texto.matchAll(/\bAVISO_[A-Z0-9_]+\s*=\s*([^;\n]+)/g)) {
      anotar(m[1]);
    }
    for (const m of texto.matchAll(/\bkind:\s*([^,}]+)/g)) anotar(m[1]);
    for (const m of texto.matchAll(
      /new NotificarAdminEvent\(\s*[^,]+,\s*([^\n]+)/g,
    )) {
      anotar(m[1]);
    }
  }
  return emitidos;
}

describe('categorías de los avisos de la bandeja', () => {
  it('todo tipo de aviso que emite el código está clasificado', () => {
    const emitidos = tiposEmitidos();
    // Si el rastreo dejara de encontrar avisos, el control no serviría de nada.
    expect(emitidos.size).toBeGreaterThan(40);
    const sinClasificar = [...emitidos.entries()]
      .filter(([tipo]) => !(tipo in CATEGORIA_POR_TIPO))
      .map(([tipo, archivo]) => `${tipo} (${archivo})`);
    expect(sinClasificar).toEqual([]);
  });

  it('cada tipo apunta a una categoría del vocabulario', () => {
    for (const categoria of Object.values(CATEGORIA_POR_TIPO)) {
      expect(CATEGORIAS_DE_AVISO).toContain(categoria);
    }
  });

  it('lo que no figura en el registro cuenta como operations', () => {
    expect(categoriaDelAviso('un_tipo_que_no_existe')).toBe('operations');
    expect(categoriaDelAviso('server_gap')).toBe('processes');
    expect(categoriaDelAviso('lead_created')).toBe('leads');
    expect(categoriaDelAviso('support_ticket_created')).toBe('support');
    expect(categoriaDelAviso('company_trial_ending')).toBe('companies');
    expect(categoriaDelAviso('document_reading_budget_reached')).toBe(
      'integrations',
    );
  });

  it('el vocabulario se valida contra la lista cerrada', () => {
    expect(esCategoriaDeAviso('processes')).toBe(true);
    expect(esCategoriaDeAviso('todo')).toBe(false);
    expect(esCategoriaDeAviso(undefined)).toBe(false);
  });

  it('tiposDeLaCategoria y tiposFueraDeLaOmision parten el registro sin superponerse', () => {
    const fuera = tiposFueraDeLaOmision();
    expect(fuera).toContain('server_gap');
    expect(fuera).not.toContain('claim_created');
    expect(tiposDeLaCategoria('operations')).toContain('claim_created');
    expect(tiposDeLaCategoria('processes').sort()).toEqual([
      'process_circuit_open',
      'process_run_alert',
      'server_gap',
    ]);
  });

  it('los contadores vacíos traen todas las categorías en 0', () => {
    expect(contadoresVacios()).toEqual({
      processes: 0,
      leads: 0,
      support: 0,
      companies: 0,
      integrations: 0,
      operations: 0,
    });
  });
});
