import { createRequire } from 'node:module';

const requerir = createRequire(__filename);

/**
 * Resuelve módulos CJS sólo al necesitarlos. Si una carga asíncrona falla, no
 * conserva ese rechazo: una llamada posterior puede reintentarlo.
 */
export function crearCargadorDiferido<T>(
  nombreDelModulo: string,
): () => Promise<T> {
  let carga: Promise<T> | null = null;
  return async (): Promise<T> => {
    carga ??= Promise.resolve().then(() => requerir(nombreDelModulo) as T);
    try {
      return await carga;
    } catch (error) {
      carga = null;
      throw error;
    }
  };
}

/** Versión síncrona para constructores cuya API pública no puede volverse async. */
export function crearCargadorPerezoso<T>(nombreDelModulo: string): () => T {
  let modulo: T | null = null;
  return (): T => {
    modulo ??= requerir(nombreDelModulo) as T;
    return modulo;
  };
}
