import type { IdentidadDeSesionService } from '../identidad/identidad-de-sesion.service';
import type { User } from '../../users/entities/user.entity';

/**
 * Doble de `IdentidadDeSesionService` para los tests del guard y de los
 * sockets que no prueban la identidad sino lo que viene después (tenant, modo
 * soporte, roles): el usuario es el que devuelva `buscar` para el correo del
 * token. La regla real (uid, respaldo por correo) se prueba en
 * `identidad-de-sesion.service.spec.ts`.
 */
export function identidadPorCorreo(
  buscar: (email: string) => Promise<User | null> | User | null,
): IdentidadDeSesionService {
  return {
    resolver: (token: { email: string }) =>
      Promise.resolve(buscar(token.email)),
  } as unknown as IdentidadDeSesionService;
}
