import { Membrete, PdfBuilder } from '../../pdf/pdf-builder';
import {
  diaCalendario,
  fechaHora,
  numero,
  numeroDeDocumento,
} from '../../pdf/pdf-formato';
import type { StopProgress } from '../domain/route-sheet-execution';
import type {
  RouteSheetExecutionDto,
  RouteSheetExecutionStopDto,
} from './dto/route-sheet-execution.dto';
import { RouteSheetDto } from './dto/route-sheet-response.dto';

const ESTADOS: Record<string, string> = {
  draft: 'Borrador',
  confirmed: 'Confirmada',
  assigned: 'En curso',
  completed: 'Cerrada',
  dissolved: 'Cancelada',
};

const hora = (iso: string | null): string =>
  iso
    ? new Intl.DateTimeFormat('es-AR', {
        timeZone: 'America/Argentina/Buenos_Aires',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(new Date(iso))
    : '-';

const AVANCE: Record<StopProgress, string> = {
  delivered: 'Entregada',
  failed: 'No entregada',
  pending: 'Pendiente',
  on_the_way: 'En camino',
  removed: 'Salió de la hoja',
};

/** El avance de una parada; un reintento sigue pendiente pero se lo aclara. */
export function avanceDeLaParada(s: RouteSheetExecutionStopDto): string {
  const base = AVANCE[s.progress] ?? s.progress;
  return s.progress === 'pending' && s.failedAttempts > 0
    ? `${base} (reintento)`
    : base;
}

/** Un intento fallido de una parada, tal como quedó en el historial de visitas. */
export interface IntentoDeLaParada {
  numero: number;
  cuando: string | null;
  motivo: string;
}

/**
 * El motivo de cada intento sale del historial de visitas fallidas (`intentos`).
 * Sin historial de esa parada no se sabe cuál fue cuál: la parada sólo guarda
 * el último motivo, que se muestra sin numerar.
 */
function motivosDeLosIntentos(
  s: RouteSheetExecutionStopDto,
  intentos: readonly IntentoDeLaParada[],
): string {
  if (intentos.length > 0) {
    return intentos.map((i) => `${i.numero}.º: ${i.motivo}`).join(' · ');
  }
  const ultimo = s.removedNote ?? s.lastFailureNote;
  return ultimo ? `Último motivo: ${ultimo}` : 'Sin motivo informado';
}

/**
 * Hoja de ruta impresa (§7.5): número, fecha, chofer, patente, salida, las
 * paradas en orden (cliente, dirección, teléfono, franja, ETA, garrafas),
 * totales y espacio para firma. El croquis del recorrido queda para después.
 */
export function renderHojaDeRuta(
  hoja: RouteSheetDto,
  membrete: Membrete,
  avance: RouteSheetExecutionDto | null = null,
  intentos: ReadonlyMap<string, readonly IntentoDeLaParada[]> = new Map(),
): Promise<Buffer> {
  const pdf = new PdfBuilder(
    `Hoja de ruta ${hoja.number ?? 'borrador'}`,
    membrete,
    {
      tipo: 'HOJA DE RUTA',
      referencia: hoja.number ? numeroDeDocumento(hoja.number) : 'Borrador',
      subtitulo: `Reparto del ${diaCalendario(hoja.planDate)}`,
    },
  );

  pdf.seccion('Recorrido').datos([
    ['Chofer', hoja.driverName ?? 'Sin asignar'],
    ['Vehículo', hoja.carPatent ?? 'Sin asignar'],
    ['Salida prevista', fechaHora(hoja.plannedStartAt)],
    ['Estado', ESTADOS[hoja.status] ?? hoja.status],
    ['Confirmada', fechaHora(hoja.confirmedAt)],
    [
      'Tiempos',
      hoja.matrixSource === 'haversine'
        ? 'Estimados en línea recta'
        : 'Por calle',
    ],
  ]);

  if (avance) {
    const p = avance.progress;
    pdf.seccion('Avance').datos([
      ['Entregadas', `${numero(p.delivered)} de ${numero(p.total)}`],
      ['No entregadas', numero(p.failed)],
      ['Pendientes', numero(p.pending)],
      ['Salieron de la hoja', numero(p.removed)],
      ['Iniciada', fechaHora(avance.startedAt)],
      ['Cerrada', fechaHora(avance.closedAt)],
    ]);
    pdf.seccion('Paradas').tabla(
      [
        { titulo: '#', peso: 1, alinear: 'right' },
        { titulo: 'Cliente', peso: 4 },
        { titulo: 'Dirección', peso: 5 },
        { titulo: 'Franja', peso: 3 },
        { titulo: 'Llega', peso: 2, alinear: 'right' },
        { titulo: 'Garrafas', peso: 2, alinear: 'right' },
        { titulo: 'Avance', peso: 3 },
      ],
      avance.stops.map((s) => [
        s.sequence === null ? '-' : String(s.sequence),
        s.customerName ?? '-',
        s.address ?? '-',
        s.slotStart && s.slotEnd
          ? `${hora(s.slotStart)} a ${hora(s.slotEnd)}`
          : (s.slotName ?? '-'),
        `${hora(s.plannedEtaAt ?? s.etaAt)}${s.late ? ' (tarde)' : ''}`,
        numero(s.units),
        avanceDeLaParada(s),
      ]),
      'La hoja no tiene paradas.',
    );
    const fallidas = avance.stops.filter(
      (s) => s.failedAttempts > 0 || s.progress === 'failed',
    );
    if (fallidas.length > 0) {
      pdf.seccion('Intentos fallidos').tabla(
        [
          { titulo: 'Cliente', peso: 4 },
          { titulo: 'Intentos', peso: 2, alinear: 'right' },
          { titulo: 'Último', peso: 3 },
          { titulo: 'Motivo', peso: 8 },
        ],
        fallidas.map((s) => [
          s.customerName ?? '-',
          numero(Math.max(s.failedAttempts, s.progress === 'failed' ? 2 : 0)),
          fechaHora(
            intentos.get(s.orderId)?.at(-1)?.cuando ??
              s.lastFailedAt ??
              s.removedAt,
          ),
          motivosDeLosIntentos(s, intentos.get(s.orderId) ?? []),
        ]),
        'Sin intentos fallidos.',
      );
    }
  } else {
    pdf.seccion('Paradas').tabla(
      [
        { titulo: '#', peso: 1, alinear: 'right' },
        { titulo: 'Cliente', peso: 4 },
        { titulo: 'Dirección', peso: 6 },
        { titulo: 'Teléfono', peso: 3 },
        { titulo: 'Franja', peso: 3 },
        { titulo: 'Llega', peso: 2, alinear: 'right' },
        { titulo: 'Garrafas', peso: 2, alinear: 'right' },
      ],
      hoja.stops.map((s) => [
        String(s.sequence),
        s.customerName ?? '-',
        s.address ?? '-',
        s.customerPhone ?? '-',
        s.slotStart && s.slotEnd
          ? `${hora(s.slotStart)} a ${hora(s.slotEnd)}`
          : (s.slotName ?? '-'),
        `${hora(s.plannedEtaAt ?? s.etaAt)}${s.late ? ' (tarde)' : ''}`,
        numero(s.units),
      ]),
      'La hoja no tiene paradas.',
    );
  }

  pdf.totales([
    { etiqueta: 'Paradas', valor: numero(hoja.stops.length) },
    { etiqueta: 'Garrafas a cargar', valor: numero(hoja.totals.units) },
    { etiqueta: 'Kilos de gas', valor: numero(hoja.totals.weightKg) },
    {
      etiqueta: 'Recorrido',
      valor: `${numero(hoja.totals.distanceKm)} km · ${numero(hoja.totals.durationMin)} min`,
      destacada: true,
    },
  ]);

  pdf
    .seccion('Observaciones')
    .texto(
      '\n\n\nFirma del chofer: ______________________________     Aclaración: ______________________________',
      { apagado: true },
    );

  return pdf.finalizar();
}
