import type { AuthenticatedUser } from '../decorators/current-user.decorator';
import type { SesionDeSoporteEnCurso } from './sesion-de-soporte';
import type { TokenDecodificado } from '../../auth/auth.service';

/**
 * Lo que el backend le agrega a la petición de Express en el camino:
 *  - `requestIdMiddleware`: `requestId` y `startTime`.
 *  - `AuthGuard`: `user`, `distributorId`, `tokenDeAcceso` y, en modo soporte, `supportSession`;
 *    si el super admin opera una empresa propia de la plataforma,
 *    `ownedCompanyId` (la misma que `distributorId`) y un usuario efectivo
 *    con rol ADMIN; el rol real se conserva para auditoría.
 *
 * Declararlo acá es lo que permite leer `context.switchToHttp().getRequest<Request>()`
 * con tipos, en lugar de tratar la petición como `any`.
 */
declare module 'express-serve-static-core' {
  interface Request {
    requestId?: string;
    startTime?: number;
    user?: AuthenticatedUser;
    distributorId?: string | null;
    supportSession?: SesionDeSoporteEnCurso;
    /**
     * Lo ya asentado de este request en modo soporte (`''` en HTTP, el campo
     * raíz en GraphQL): evita duplicar la fila entre interceptor y filtro.
     */
    supportReadLogged?: Set<string>;
    ownedCompanyId?: string;
    /** El token de Firebase ya verificado con el que se identificó la request. */
    tokenDeAcceso?: TokenDecodificado;
  }
}
