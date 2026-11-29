import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  esGraphql,
  requestDelContexto,
} from '../../common/contexto/request-del-contexto';
import { SIN_CONTROL_DE_ACCESO_KEY } from '../../common/decorators/sin-control-de-acceso.decorator';
import { SIN_DISTRIBUIDORA_KEY } from '../../common/decorators/sin-distribuidora.decorator';
import { AccesoDeLaEmpresa } from './acceso-de-la-empresa.service';
import { empresaSuspendida } from './errores';

/**
 * Guard GLOBAL, inmediatamente después de `AuthGuard` (necesita el tenant ya
 * resuelto): una empresa que la plataforma suspendió no opera. Si el acceso de
 * la empresa de la request (`AccesoDeLaEmpresa.vigente`, con su caché por
 * versión) es `blocked`, responde 403 `COMPANY_SUSPENDED`.
 *
 * El tenant es `request.distributorId` tal como lo dejó `AuthGuard`: el del
 * perfil del admin y del chofer, el `X-Distributor` del cliente (por uuid o por
 * slug) y, para el super admin, la empresa de su sesión de soporte o la propia
 * de la plataforma. Así no hay un camino por el que una suspendida se cuele.
 *
 * Deja pasar, en este orden:
 *  - lo que no es HTTP ni GraphQL (los sockets se controlan en el handshake);
 *  - las rutas `@Public()` (no tienen sesión; la misma marca que mira `AuthGuard`);
 *  - `@SinControlDeAcceso()`: el núcleo que una suspendida sigue usando (chat y
 *    tickets con la plataforma, el consentimiento del modo soporte);
 *  - `@SinDistribuidora()`: rutas de plataforma y de la propia cuenta (abrir y
 *    cerrar sesión, «mis permisos»), que no operan sobre la empresa;
 *  - la request sin empresa (`distributorId` nulo);
 *  - el super admin en modo soporte: ve la suspendida en sólo lectura (decisión
 *    del 28/11); que no escriba lo garantizan `AlcanceGuard` y la base.
 */
@Injectable()
export class EstadoDeLaEmpresaGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly acceso: AccesoDeLaEmpresa,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (ctx.getType() !== 'http' && !esGraphql(ctx)) return true;
    if (this.reflector.get<boolean | undefined>('isPublic', ctx.getHandler())) {
      return true;
    }
    const objetivos = [ctx.getHandler(), ctx.getClass()];
    if (
      this.reflector.getAllAndOverride<boolean | undefined>(
        SIN_CONTROL_DE_ACCESO_KEY,
        objetivos,
      ) ||
      this.reflector.getAllAndOverride<boolean | undefined>(
        SIN_DISTRIBUIDORA_KEY,
        objetivos,
      )
    ) {
      return true;
    }
    const request = requestDelContexto(ctx);
    const distributorId = request.distributorId;
    if (!distributorId) return true;
    if (request.supportSession) return true;
    const acceso = await this.acceso.vigente(distributorId);
    if (acceso.nivel !== 'blocked') return true;
    throw empresaSuspendida();
  }
}
