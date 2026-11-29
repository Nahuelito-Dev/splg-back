import { SetMetadata } from '@nestjs/common';

export const SIN_CONTROL_DE_ACCESO_KEY = 'sinControlDeAcceso';

/**
 * Núcleo que una empresa usa aunque esté restringida o suspendida (diseño de
 * plataforma §6, `AccesoDeLaEmpresa`): el chat con la plataforma y los
 * tickets, porque es justo cuando más se necesita (diseño de comunicación
 * §4.2.2), y el consentimiento del modo soporte. `EstadoDeLaEmpresaGuard`
 * (el que corta a la empresa suspendida con 403 `COMPANY_SUSPENDED`) lee esta
 * marca en el método o en la clase y deja pasar. Un test fija que ningún
 * endpoint de C1 la pierde.
 */
export const SinControlDeAcceso = () =>
  SetMetadata(SIN_CONTROL_DE_ACCESO_KEY, true);
