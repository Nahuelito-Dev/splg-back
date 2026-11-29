import { SetMetadata } from '@nestjs/common';

export const ADMITE_CLIENTE_VETADO_KEY = 'admiteClienteVetado';

/**
 * Marca una ruta (o un controller entero) que un cliente vetado por la empresa
 * SÍ puede usar con ella: cancelar un pedido que ya tenía y reclamar. Para
 * `AuthGuard`, el veto no corta esa ruta aunque llegue el `X-Distributor` de la
 * empresa que lo vetó. Todo lo demás —pedir, cotizar, editar— sigue cortado.
 */
export const AdmiteClienteVetado = () =>
  SetMetadata(ADMITE_CLIENTE_VETADO_KEY, true);
