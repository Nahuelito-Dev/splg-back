import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { FUNCIONES_DE_LOS_CHECKS } from './funciones-de-los-checks';

describe('funciones de los CHECK de las entidades', () => {
  it('toda función `es_…` que usa una entidad está en la lista', () => {
    const raiz = join(__dirname, '..', '..');
    const usadas = new Set(
      readdirSync(raiz, { recursive: true, encoding: 'utf8' })
        .filter((archivo) => archivo.endsWith('.entity.ts'))
        .flatMap(
          (archivo) =>
            readFileSync(join(raiz, archivo), 'utf8').match(
              /\bes_[a-z_]+(?=\()/g,
            ) ?? [],
        ),
    );
    const creadas = FUNCIONES_DE_LOS_CHECKS.map(
      (sql) => /FUNCTION (\w+)\(/.exec(sql)?.[1],
    );
    expect(usadas.size).toBeGreaterThan(0);
    expect([...usadas].filter((f) => !creadas.includes(f))).toEqual([]);
  });
});
