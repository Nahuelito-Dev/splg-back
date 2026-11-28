import { PdfBrandingService } from '../../pdf/pdf-branding.service';
import { MEMBRETE_DE_PRUEBA } from '../../pdf/datos-de-prueba';
import { RouteSheetPdfService } from './route-sheet-pdf.service';
import { RouteBatchStatus } from '../domain/route-batch.enums';
import { FailedVisitQueryService } from '../../failed-visit/failed-visit-query.service';
import { RouteSheetExecutionQueryService } from './route-sheet-execution-query.service';
import { RouteSheetQueryService } from './route-sheet-query.service';
import { textoDePdf } from '../../pdf/texto-de-pdf-de-prueba';
import { DIST, hojaDto } from './route-sheet.fixtures';

describe('RouteSheetPdfService', () => {
  const armar = (
    number: number | null,
    status: RouteBatchStatus = RouteBatchStatus.CONFIRMED,
  ) => {
    const query = {
      detalle: jest.fn().mockResolvedValue(hojaDto({ number, status })),
    };
    const ejecucion = {
      seguimiento: jest.fn().mockResolvedValue({
        progress: { total: 1, delivered: 1, failed: 0, removed: 0, pending: 0 },
        startedAt: null,
        closedAt: null,
        stops: [],
      }),
    };
    const branding = {
      membreteDe: jest.fn().mockResolvedValue(MEMBRETE_DE_PRUEBA),
    };
    const visitas = { historial: jest.fn().mockResolvedValue([]) };
    return {
      query,
      ejecucion,
      visitas,
      branding,
      svc: new RouteSheetPdfService(
        query as unknown as RouteSheetQueryService,
        branding as unknown as PdfBrandingService,
        ejecucion as unknown as RouteSheetExecutionQueryService,
        visitas as unknown as FailedVisitQueryService,
      ),
    };
  };

  it('lee la hoja y el membrete de la distribuidora; el nombre lleva el día y el número', async () => {
    const { svc, query, branding } = armar(7);
    const r = await svc.pdf(DIST, 'c0ffee00-aaaa-bbbb-cccc-000000000001');
    expect(query.detalle).toHaveBeenCalledWith(
      DIST,
      'c0ffee00-aaaa-bbbb-cccc-000000000001',
    );
    expect(branding.membreteDe).toHaveBeenCalledWith(DIST);
    expect(r.contenido.subarray(0, 5).toString()).toBe('%PDF-');
    expect(r.nombre).toBe('hoja-de-ruta-2026-11-14-0007.pdf');
  });

  it('un borrador se nombra con el comienzo del id', async () => {
    const { svc } = armar(null);
    const r = await svc.pdf(DIST, 'c0ffee00-aaaa-bbbb-cccc-000000000001');
    expect(r.nombre).toBe('hoja-de-ruta-2026-11-14-borrador-c0ffee00.pdf');
  });

  it('una hoja confirmada sin iniciar no pide el avance', async () => {
    const { svc, ejecucion } = armar(7, RouteBatchStatus.CONFIRMED);
    const r = await svc.pdf(DIST, 'c0ffee00-aaaa-bbbb-cccc-000000000001');
    expect(ejecucion.seguimiento).not.toHaveBeenCalled();
    expect(textoDePdf(r.contenido)).not.toContain('AVANCE');
  });

  it.each([RouteBatchStatus.ASSIGNED, RouteBatchStatus.COMPLETED])(
    'una hoja %s imprime el avance de su ejecución',
    async (estado) => {
      const { svc, ejecucion } = armar(7, estado);
      const r = await svc.pdf(DIST, 'c0ffee00-aaaa-bbbb-cccc-000000000001');
      expect(ejecucion.seguimiento).toHaveBeenCalledWith(
        DIST,
        'c0ffee00-aaaa-bbbb-cccc-000000000001',
      );
      expect(textoDePdf(r.contenido)).toContain('AVANCE');
    },
  );

  it('los motivos de los intentos salen del historial de visitas, no de la nota de la parada (que el 2.º intento pisa)', async () => {
    const { svc, ejecucion, visitas } = armar(7, RouteBatchStatus.ASSIGNED);
    // Como deja la parada el 2.º intento: `lastFailureNote` y `removedNote` con el MISMO motivo (el último).
    ejecucion.seguimiento.mockResolvedValue({
      progress: { total: 1, delivered: 0, failed: 1, removed: 0, pending: 0 },
      startedAt: '2026-11-14T11:00:00.000Z',
      closedAt: null,
      stops: [
        {
          orderId: 'o1',
          sequence: null,
          progress: 'failed',
          failedAttempts: 2,
          lastFailedAt: '2026-11-14T12:30:00.000Z',
          lastFailureNote: 'Motivo SEGUNDO',
          removedNote: 'Motivo SEGUNDO',
          removedAt: '2026-11-14T12:30:00.000Z',
          customerName: 'Ana',
          units: 1,
        },
      ],
    });
    const visita = (over: Record<string, unknown>) => ({
      orderId: 'o1',
      deliveryKind: 'route_sheet',
      reason: 'other',
      reasonLabel: 'Otro motivo',
      ...over,
    });
    visitas.historial.mockResolvedValue([
      // El historial viene de la más nueva a la más vieja; incluye una visita de otra hoja y una de otro circuito.
      visita({
        note: 'Motivo SEGUNDO',
        failedAt: new Date('2026-11-14T12:30:00Z'),
      }),
      visita({
        note: 'Motivo PRIMERO',
        failedAt: new Date('2026-11-14T12:00:00Z'),
      }),
      visita({
        note: 'Motivo VIEJO',
        failedAt: new Date('2026-11-10T12:00:00Z'),
      }),
      visita({
        note: 'Motivo SUELTO',
        deliveryKind: 'single',
        failedAt: new Date('2026-11-14T12:10:00Z'),
      }),
    ]);
    const r = await svc.pdf(DIST, 'c0ffee00-aaaa-bbbb-cccc-000000000001');
    const texto = textoDePdf(r.contenido);
    expect(visitas.historial).toHaveBeenCalledWith('o1');
    expect(texto).toContain('1.º: Motivo PRIMERO');
    expect(texto).toContain('2.º: Motivo SEGUNDO');
    expect(texto).not.toContain('VIEJO');
    expect(texto).not.toContain('SUELTO');
  });
});
