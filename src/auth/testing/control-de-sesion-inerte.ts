import type { Provider } from '@nestjs/common';
import { ControlDeSesionService } from '../sesion/control-de-sesion.service';

/**
 * Un `ControlDeSesionService` para las pruebas que arman el `AuthGuard` y no
 * prueban la sesión única: se comporta como con la exigencia apagada (sin
 * `X-Session-Id`, pasa). Si una prueba manda el encabezado, falla a la vista:
 * esa prueba tiene que usar el servicio real.
 */
export function controlDeSesionInerte(): ControlDeSesionService {
  return {
    verificar: (sessionId: unknown) =>
      sessionId === undefined
        ? Promise.resolve()
        : Promise.reject(
            new Error('El doble inerte no valida X-Session-Id: usá el real'),
          ),
  } as unknown as ControlDeSesionService;
}

export const CONTROL_DE_SESION_INERTE: Provider = {
  provide: ControlDeSesionService,
  useFactory: controlDeSesionInerte,
};
