import {
  CATALOGO_DE_PERMISOS,
  esPermiso,
  etiquetaDelPermiso,
  ordenarPermisos,
  PERMISO_ROLES,
  PERMISOS,
  permisoImplicado,
  permisosDesconocidos,
  permisosEfectivos,
  type Permiso,
} from './catalogo';

describe('catálogo de permisos del personal', () => {
  it('trae los permisos del diseño, con clave modulo.accion y sin repetidos', () => {
    expect(PERMISOS).toHaveLength(37);
    expect(new Set(PERMISOS).size).toBe(PERMISOS.length);
    for (const p of PERMISOS) {
      expect(p).toMatch(/^[a-z]+\.[a-z]+$/);
    }
    expect(PERMISOS).toEqual(
      expect.arrayContaining([
        'pedidos.ver',
        'despacho.gestionar',
        'caja.anular',
        'lectura.decidir',
        'administradores.gestionar',
        'roles.gestionar',
        'soporte.ver',
        'soporte.gestionar',
        'asistente.ver',
        'asistente.gestionar',
        'avisos.reenviar',
      ]),
    );
    expect(PERMISO_ROLES).toBe('roles.gestionar');
  });

  it('cada módulo y cada permiso tiene etiqueta y descripción en castellano', () => {
    for (const modulo of CATALOGO_DE_PERMISOS) {
      expect(modulo.etiqueta.length).toBeGreaterThan(3);
      for (const p of modulo.permisos) {
        expect(p.etiqueta).toMatch(/^[a-z]/);
        expect(p.descripcion).toMatch(/\.$/);
      }
    }
    expect(etiquetaDelPermiso('pedidos.gestionar')).toBe(
      'gestionar los pedidos',
    );
  });

  it('reconoce lo que está en el catálogo y lista lo que no, sin repetir', () => {
    expect(esPermiso('flota.ver')).toBe(true);
    expect(esPermiso('flota.borrar')).toBe(false);
    expect(
      permisosDesconocidos(['flota.ver', 'x.y', 'x.y', 'pedidos.todo']),
    ).toEqual(['x.y', 'pedidos.todo']);
  });

  it('cada permiso de acción implica el ver de su grupo, si existe', () => {
    const esperado = CATALOGO_DE_PERMISOS.flatMap((grupo) => {
      const verDelGrupo =
        grupo.permisos.find((permiso) => permiso.clave === `${grupo.clave}.ver`)
          ?.clave ?? null;
      return grupo.permisos.map((permiso) => {
        if (permiso.clave.endsWith('.ver')) return [permiso.clave, null];
        const [modulo] = permiso.clave.split('.');
        const verDelPermiso =
          PERMISOS.find((candidato) => candidato === `${modulo}.ver`) ?? null;
        return [permiso.clave, verDelPermiso ?? verDelGrupo];
      });
    });
    const obtenido = esperado.map(([clave]) => [
      clave,
      permisoImplicado(clave as Permiso),
    ]);
    expect(obtenido).toEqual(esperado);
    expect(permisoImplicado('lectura.decidir')).toBe('lectura.ver');
    expect(permisoImplicado('caja.anular')).toBe('finanzas.ver');
  });

  it('los efectivos suman los ver implícitos y descartan lo que no está en el catálogo', () => {
    expect([
      ...permisosEfectivos([
        'stock.gestionar',
        'compras.gestionar',
        'lectura.decidir',
        'caja.anular',
        'viejo.x',
      ]),
    ]).toEqual([
      'stock.gestionar',
      'stock.ver',
      'compras.gestionar',
      'lectura.decidir',
      'lectura.ver',
      'caja.anular',
      'finanzas.ver',
    ]);
  });

  it('ordena como el catálogo', () => {
    expect(
      ordenarPermisos(['roles.gestionar', 'pedidos.ver', 'clientes.ver']),
    ).toEqual(['pedidos.ver', 'clientes.ver', 'roles.gestionar']);
  });
});
