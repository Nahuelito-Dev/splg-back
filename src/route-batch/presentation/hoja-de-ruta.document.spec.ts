import { MEMBRETE_DE_PRUEBA } from '../../pdf/datos-de-prueba';
import { textoDePdf } from '../../pdf/texto-de-pdf-de-prueba';
import { RouteMatrixSource } from '../../order/entities/route-batch.entity';
import { hojaDto } from '../application/route-sheet.fixtures';
import { RouteBatchStatus } from '../domain/route-batch.enums';
import { avanceDeLaParada, renderHojaDeRuta } from './hoja-de-ruta.document';
import type {
  RouteSheetExecutionDto,
  RouteSheetExecutionStopDto,
} from './dto/route-sheet-execution.dto';

const esPdf = (b: Buffer) => b.subarray(0, 5).toString() === '%PDF-';

describe('hoja de ruta en PDF', () => {
  it('lleva número, chofer, patente, la parada con su franja y llegada, totales y la firma', async () => {
    const pdf = await renderHojaDeRuta(hojaDto(), MEMBRETE_DE_PRUEBA);
    expect(esPdf(pdf)).toBe(true);
    const texto = textoDePdf(pdf);
    expect(texto).toContain('HOJA DE RUTA');
    expect(texto).toContain('Juan Chofer');
    expect(texto).toContain('AB123CD');
    expect(texto).toContain('Ana Gómez');
    expect(texto).toContain('08:00 a 12:00');
    expect(texto).toContain('08:20');
    expect(texto).toContain('Confirmada');
    expect(texto).toContain('Por calle');
    expect(texto).toContain('Firma del chofer');
  });

  it('un borrador sin chofer ni vehículo, en línea recta, con una parada tarde y otra sin franja', async () => {
    const base = hojaDto();
    const texto = textoDePdf(
      await renderHojaDeRuta(
        hojaDto({
          number: null,
          status: RouteBatchStatus.DRAFT,
          driverName: null,
          carPatent: null,
          matrixSource: RouteMatrixSource.HAVERSINE,
          stops: [
            { ...base.stops[0], late: true, plannedEtaAt: null },
            {
              ...base.stops[0],
              orderId: 'o2',
              sequence: 2,
              customerName: null,
              address: null,
              customerPhone: null,
              slotStart: null,
              slotEnd: null,
              slotName: null,
              etaAt: null,
              plannedEtaAt: null,
            },
          ],
        }),
        MEMBRETE_DE_PRUEBA,
      ),
    );
    expect(texto).toContain('Borrador');
    expect(texto).toContain('Sin asignar');
    expect(texto).toContain('Estimados en línea recta');
    expect(texto).toContain('(tarde)');
  });

  it('una hoja sin paradas y con un estado desconocido no rompe', async () => {
    const texto = textoDePdf(
      await renderHojaDeRuta(
        hojaDto({ stops: [], status: 'otro' as RouteBatchStatus }),
        MEMBRETE_DE_PRUEBA,
      ),
    );
    expect(texto).toContain('La hoja no tiene paradas.');
    expect(texto).toContain('otro');
  });

  describe('con el avance de la hoja iniciada', () => {
    const parada = (
      over: Partial<RouteSheetExecutionStopDto> = {},
    ): RouteSheetExecutionStopDto => ({
      orderId: 'o1',
      sequence: 1,
      progress: 'pending',
      removedReason: null,
      removedNote: null,
      removedAt: null,
      arrivedAt: null,
      waitExpiresAt: null,
      failedAttempts: 0,
      lastFailedAt: null,
      lastFailureNote: null,
      awaitingAdmin: false,
      rescheduledTo: null,
      customerName: 'Ana Gómez',
      customerPhone: '3764000000',
      address: 'Calle 1 123',
      lat: -27.4,
      lng: -55.9,
      slotName: null,
      slotStart: '2026-11-14T11:00:00.000Z',
      slotEnd: '2026-11-14T15:00:00.000Z',
      etaAt: '2026-11-14T11:20:00.000Z',
      plannedEtaAt: null,
      notifiedWindowStart: null,
      notifiedWindowEnd: null,
      late: false,
      units: 2,
      emptiesExpected: 0,
      weightKg: 20,
      unpaidOnline: false,
      cashToCollect: null,
      items: [],
      ...over,
    });
    const ejecucion = (
      stops: RouteSheetExecutionStopDto[],
    ): RouteSheetExecutionDto =>
      ({
        progress: { total: 4, delivered: 1, failed: 1, removed: 0, pending: 2 },
        startedAt: '2026-11-14T11:00:00.000Z',
        closedAt: null,
        stops,
      }) as unknown as RouteSheetExecutionDto;

    const stops = [
      parada({
        orderId: 'e',
        customerName: 'Entregada SA',
        progress: 'delivered',
      }),
      parada({
        orderId: 'r',
        sequence: 3,
        customerName: 'Reintento SRL',
        failedAttempts: 1,
        lastFailedAt: '2026-11-14T12:00:00.000Z',
        lastFailureNote: 'El cliente no estaba',
      }),
      parada({
        orderId: 'p',
        sequence: 4,
        customerName: 'Pendiente SA',
      }),
      parada({
        orderId: 'f',
        sequence: null,
        customerName: 'Fallida SA',
        progress: 'failed',
        failedAttempts: 2,
        lastFailedAt: '2026-11-14T12:30:00.000Z',
        lastFailureNote: 'El cliente no estaba',
        removedReason:
          'rescheduled' as RouteSheetExecutionStopDto['removedReason'],
        removedNote: 'La dirección no es correcta: portón cerrado',
      }),
    ];

    it('marca cada parada como entregada, no entregada o pendiente y resume el avance', async () => {
      const texto = textoDePdf(
        await renderHojaDeRuta(hojaDto(), MEMBRETE_DE_PRUEBA, ejecucion(stops)),
      );
      expect(texto).toContain('AVANCE');
      expect(texto).toContain('1 de 4');
      expect(texto).toContain('Entregada');
      expect(texto).toContain('No entregada');
      expect(texto).toContain('Pendiente');
      expect(texto).toContain('(reintento)');
      expect(texto).toContain('Entregada SA');
      expect(texto).toContain('Fallida SA');
    });

    it('lista los intentos fallidos con el motivo de cada intento del historial', async () => {
      const texto = textoDePdf(
        await renderHojaDeRuta(
          hojaDto(),
          MEMBRETE_DE_PRUEBA,
          ejecucion(stops),
          new Map([
            [
              'f',
              [
                {
                  numero: 1,
                  cuando: '2026-11-14T12:00:00.000Z',
                  motivo: 'El cliente no estaba',
                },
                {
                  numero: 2,
                  cuando: '2026-11-14T12:30:00.000Z',
                  motivo: 'La dirección no es correcta: portón cerrado',
                },
              ],
            ],
          ]),
        ),
      );
      expect(texto).toContain('INTENTOS FALLIDOS');
      expect(texto).toContain('1.º: El cliente no estaba');
      expect(texto).toContain('2.º: La dirección no es correcta');
    });

    it('sin historial de la parada no numera: muestra sólo el último motivo', async () => {
      const texto = textoDePdf(
        await renderHojaDeRuta(hojaDto(), MEMBRETE_DE_PRUEBA, ejecucion(stops)),
      );
      expect(texto).toContain('Último motivo');
      expect(texto).not.toContain('1.º');
      expect(texto).not.toContain('2.º');
    });

    it('sin intentos fallidos no hay sección de intentos', async () => {
      const texto = textoDePdf(
        await renderHojaDeRuta(
          hojaDto(),
          MEMBRETE_DE_PRUEBA,
          ejecucion([stops[0], stops[2]]),
        ),
      );
      expect(texto).toContain('AVANCE');
      expect(texto).not.toContain('INTENTOS FALLIDOS');
    });

    it('sin avance (hoja sin iniciar) el PDF no lo muestra', async () => {
      const texto = textoDePdf(
        await renderHojaDeRuta(hojaDto(), MEMBRETE_DE_PRUEBA),
      );
      expect(texto).not.toContain('AVANCE');
      expect(texto).not.toContain('INTENTOS FALLIDOS');
    });

    it('un intento fallido sin motivo informado lo dice', async () => {
      const texto = textoDePdf(
        await renderHojaDeRuta(
          hojaDto(),
          MEMBRETE_DE_PRUEBA,
          ejecucion([parada({ failedAttempts: 1, lastFailedAt: null })]),
        ),
      );
      expect(texto).toContain('Sin motivo informado');
    });

    it('el avance de una parada que salió de la hoja o va en camino', () => {
      expect(avanceDeLaParada(parada({ progress: 'removed' }))).toBe(
        'Salió de la hoja',
      );
      expect(avanceDeLaParada(parada({ progress: 'on_the_way' }))).toBe(
        'En camino',
      );
    });
  });
});
