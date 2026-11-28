import { Injectable } from '@nestjs/common';
import { PdfBrandingService } from '../../pdf/pdf-branding.service';
import { FailedVisitQueryService } from '../../failed-visit/failed-visit-query.service';
import {
  DeliveryKind,
  FailedVisitReason,
} from '../../failed-visit/domain/nueva-visita';
import {
  IntentoDeLaParada,
  renderHojaDeRuta,
} from '../presentation/hoja-de-ruta.document';
import type { RouteSheetExecutionDto } from '../presentation/dto/route-sheet-execution.dto';
import { RouteBatchStatus } from '../domain/route-batch.enums';
import { RouteSheetExecutionQueryService } from './route-sheet-execution-query.service';
import { RouteSheetQueryService } from './route-sheet-query.service';

/** La hoja de ruta en PDF, con la marca de la distribuidora y, si ya salió, su avance (§7.5). */
@Injectable()
export class RouteSheetPdfService {
  constructor(
    private readonly query: RouteSheetQueryService,
    private readonly branding: PdfBrandingService,
    private readonly ejecucion: RouteSheetExecutionQueryService,
    private readonly visitas: FailedVisitQueryService,
  ) {}

  async pdf(
    distributorId: string,
    id: string,
  ): Promise<{ contenido: Buffer; nombre: string }> {
    const hoja = await this.query.detalle(distributorId, id);
    // Una hoja iniciada (o cerrada) imprime también cómo fue: el avance por parada.
    const avance =
      hoja.status === RouteBatchStatus.ASSIGNED ||
      hoja.status === RouteBatchStatus.COMPLETED
        ? await this.ejecucion.seguimiento(distributorId, id)
        : null;
    const contenido = await renderHojaDeRuta(
      hoja,
      await this.branding.membreteDe(distributorId),
      avance,
      avance ? await this.intentos(avance) : undefined,
    );
    const sufijo = hoja.number
      ? String(hoja.number).padStart(4, '0')
      : `borrador-${id.slice(0, 8)}`;
    return { contenido, nombre: `hoja-de-ruta-${hoja.planDate}-${sufijo}.pdf` };
  }

  /**
   * Los intentos de cada parada con fallos: salen del historial de visitas
   * fallidas (una fila por intento, con su motivo), sólo los de esta hoja
   * (circuito `route_sheet` desde que se inició), del primero al último.
   */
  private async intentos(
    avance: RouteSheetExecutionDto,
  ): Promise<Map<string, IntentoDeLaParada[]>> {
    const desde = avance.startedAt ? new Date(avance.startedAt).getTime() : 0;
    const resultado = new Map<string, IntentoDeLaParada[]>();
    for (const s of avance.stops) {
      if (s.failedAttempts === 0 && s.progress !== 'failed') continue;
      const filas = (await this.visitas.historial(s.orderId))
        .filter(
          (v) =>
            v.deliveryKind === DeliveryKind.ROUTE_SHEET &&
            new Date(v.failedAt).getTime() >= desde,
        )
        .sort(
          (a, b) =>
            new Date(a.failedAt).getTime() - new Date(b.failedAt).getTime(),
        );
      resultado.set(
        s.orderId,
        filas.map((v, i) => ({
          numero: i + 1,
          cuando: new Date(v.failedAt).toISOString(),
          // «Otro motivo» con nota: la nota ya trae el detalle (y el motivo de la hoja sin equivalente).
          motivo:
            v.reason === FailedVisitReason.OTHER && v.note
              ? v.note
              : v.note
                ? `${v.reasonLabel}: ${v.note}`
                : v.reasonLabel,
        })),
      );
    }
    return resultado;
  }
}
