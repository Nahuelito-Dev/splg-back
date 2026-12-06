import { json } from 'express';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { CODIGOS_DE_LEAD } from '../application/lead-errors';

/** Tope del cuerpo del alta pública: un formulario no pesa más. */
export const TOPE_DEL_CUERPO_BYTES = 32 * 1024;

const RUTA_DEL_ALTA = '/v3/public/leads';

type PedidoConCuerpoCrudo = Request & { rawBody?: Buffer };

/**
 * Lee el cuerpo JSON del alta pública de leads con el tope de 32 KB aplicado
 * mientras se lee (antes de parsear y de guardar nada), y conserva el cuerpo
 * crudo en `req.rawBody` para verificar la firma. Un cuerpo más grande
 * responde 413 `LEAD_PAYLOAD_TOO_LARGE`. Va antes del parser global de la app:
 * el cuerpo ya leído no se vuelve a leer.
 */
export function limiteDelCuerpoDeLeads(): RequestHandler {
  const leer = json({
    limit: TOPE_DEL_CUERPO_BYTES,
    verify: (req, _res, buffer) => {
      (req as PedidoConCuerpoCrudo).rawBody = buffer;
    },
  });
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method !== 'POST' || !req.path.endsWith(RUTA_DEL_ALTA)) {
      next();
      return;
    }
    leer(req, res, (error?: unknown) => {
      if (
        error &&
        typeof error === 'object' &&
        'type' in error &&
        error.type === 'entity.too.large'
      ) {
        res.status(413).json({
          statusCode: 413,
          message: 'El pedido es demasiado grande',
          error: 'Archivo demasiado grande',
          code: CODIGOS_DE_LEAD.PAYLOAD_TOO_LARGE,
        });
        return;
      }
      next(error);
    });
  };
}
