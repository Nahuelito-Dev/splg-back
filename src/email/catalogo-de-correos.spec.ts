import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import {
  CATALOGO_DE_CORREOS,
  CORREO_SIN_CATALOGAR,
  definicionDeCorreo,
  etiquetaDeCorreo,
} from './catalogo-de-correos';

function archivos(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const ruta = join(dir, n);
    if (statSync(ruta).isDirectory()) return archivos(ruta);
    return ruta.endsWith('.ts') && !ruta.endsWith('.spec.ts') ? [ruta] : [];
  });
}

describe('catálogo de correos', () => {
  it('cada tipo tiene etiqueta en castellano, prioridad 0 a 2 y vigencia positiva', () => {
    for (const [tipo, d] of Object.entries(CATALOGO_DE_CORREOS)) {
      expect(d.etiqueta.length).toBeGreaterThan(3);
      expect([0, 1, 2]).toContain(d.prioridad);
      expect(d.vigenciaMs).toBeGreaterThan(0);
      expect(tipo).toMatch(/^[A-Z_]+$/);
    }
  });

  it('el reseteo y la verificación son los más urgentes; el reseteo dura 30 min', () => {
    expect(CATALOGO_DE_CORREOS.PASSWORD_RESET.prioridad).toBe(0);
    expect(CATALOGO_DE_CORREOS.PASSWORD_RESET.vigenciaMs).toBe(30 * 60_000);
    expect(CATALOGO_DE_CORREOS.EMAIL_VERIFICATION.prioridad).toBe(0);
  });

  it('un tipo sin catalogar usa la definición por omisión y su etiqueta es el tipo', () => {
    expect(definicionDeCorreo('NO_EXISTE')).toBe(CORREO_SIN_CATALOGAR);
    expect(etiquetaDeCorreo('NO_EXISTE')).toBe('NO_EXISTE');
    expect(etiquetaDeCorreo('WELCOME')).toBe('Bienvenida');
  });

  it('un nombre heredado de Object no es un tipo', () => {
    expect(definicionDeCorreo('constructor')).toBe(CORREO_SIN_CATALOGAR);
  });

  /**
   * Contrato: todo `registro: { type: '…' }` del código y toda plantilla que
   * `EmailService` manda figura en el catálogo (si no, el panel mostraría el
   * tipo crudo y usaría la vigencia por omisión).
   */
  it('todo tipo de correo que el código manda figura en el catálogo', () => {
    const tipos = new Set<string>();
    for (const archivo of archivos(join(__dirname, '..'))) {
      const texto = readFileSync(archivo, 'utf8');
      for (const m of texto.matchAll(
        /registro:\s*\{[^}]*?type:\s*'([A-Z_]+)'/gs,
      )) {
        tipos.add(m[1]);
      }
    }
    // Los que `EmailService` deriva del nombre de la plantilla.
    for (const plantilla of [
      'password-reset',
      'email-verification',
      'welcome',
      'email-change-notification',
    ]) {
      tipos.add(plantilla.toUpperCase().replace(/[^A-Z0-9]+/g, '_'));
    }
    expect(tipos.size).toBeGreaterThan(10);
    const sinCatalogar = [...tipos].filter(
      (t) => !Object.hasOwn(CATALOGO_DE_CORREOS, t),
    );
    expect(sinCatalogar).toEqual([]);
  });
});
