import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { map, Observable } from 'rxjs';
import {
  esGraphql,
  requestDelContexto,
} from '../../common/contexto/request-del-contexto';
import { enmascararDatos } from './datos-sensibles';

/**
 * Modo soporte: sin el alcance `personal_data` la respuesta sale con los datos
 * de las personas ocultos; los bancarios y las credenciales, siempre. Se
 * registra ANTES que `ClassSerializerInterceptor` (en la vuelta corre después):
 * así ve lo mismo que va a recibir el panel. Los exportes escriben el archivo
 * directo en la respuesta y los enmascara `fuente()`.
 */
@Injectable()
export class SupportMaskingInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http' && !esGraphql(context))
      return next.handle();
    const request = requestDelContexto(context);
    const sesion = request?.supportSession;
    if (!sesion) return next.handle();
    const opciones = {
      conDatosPersonales: sesion.scope.includes('personal_data'),
      userIdPropio: request.user?.user_id,
    };
    return next
      .handle()
      .pipe(map((body: unknown) => enmascararDatos(body, opciones)));
  }
}
