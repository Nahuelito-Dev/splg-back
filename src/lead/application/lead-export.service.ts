import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassThrough, Readable } from 'node:stream';
import { diaArgentino } from '../../common/utils/dias-argentina';
import {
  type Celda,
  type Columna,
  type Encabezado,
  ExportFormat,
} from '../../exports/export.types';
import { entero, fechaHora, texto } from '../../exports/sources/columnas';
import { streamCsv } from '../../exports/writers/csv-export.writer';
import { escribirXlsx } from '../../exports/writers/xlsx-export.writer';
import {
  LeadDiscardReason,
  LeadSource,
  LeadStatus,
} from '../domain/lead.enums';
import type { Lead } from '../entities/lead.entity';
import type { QueryLeadFiltersDto } from '../presentation/dto/lead-input.dto';
import { LeadQueriesService, LOTE_DE_EXPORTE } from './lead-queries.service';

const MAXIMO_POR_DEFECTO = 50_000;

const ESTADO: Readonly<Record<LeadStatus, string>> = {
  [LeadStatus.NEW]: 'Nuevo',
  [LeadStatus.IN_REVIEW]: 'En revisión',
  [LeadStatus.CONTACTED]: 'Contactado',
  [LeadStatus.IN_PROGRESS]: 'En curso',
  [LeadStatus.WON]: 'Ganado',
  [LeadStatus.CUSTOMER]: 'Cliente',
  [LeadStatus.DISCARDED]: 'Descartado',
};

const ORIGEN: Readonly<Record<LeadSource, string>> = {
  [LeadSource.LANDING_FORM]: 'Formulario de la landing',
  [LeadSource.WHATSAPP]: 'WhatsApp',
  [LeadSource.MANUAL]: 'Carga manual',
};

const MOTIVO: Readonly<Record<LeadDiscardReason, string>> = {
  [LeadDiscardReason.NOT_INTERESTED]: 'No le interesa',
  [LeadDiscardReason.NO_BUDGET]: 'Sin presupuesto',
  [LeadDiscardReason.DUPLICATE]: 'Repetido',
  [LeadDiscardReason.UNREACHABLE]: 'No se pudo contactar',
  [LeadDiscardReason.OUT_OF_SCOPE]: 'Fuera de alcance',
  [LeadDiscardReason.OTHER]: 'Otro',
};

const COLUMNAS: Columna<Lead>[] = [
  fechaHora('Alta', (l) => l.createdAt),
  texto('Estado', (l) => ESTADO[l.status], 14),
  texto('Origen', (l) => ORIGEN[l.source], 22),
  texto('Nombre', (l) => l.contactName),
  texto('Empresa', (l) => l.companyName),
  texto('Ciudad', (l) => l.city),
  entero('Choferes', (l) => l.driversCount),
  entero('Pedidos por día', (l) => l.ordersPerDay),
  texto('Correo', (l) => l.email),
  texto('Teléfono', (l) => l.phone, 18),
  texto('Responsable', (l) => l.assignee?.fullName ?? null),
  texto('Motivo del descarte', (l) =>
    l.discardReason ? MOTIVO[l.discardReason] : null,
  ),
  fechaHora('Última actividad', (l) => l.lastActivityAt),
  texto('Mensaje', (l) => l.message, 60),
];

const ENCABEZADOS: Encabezado[] = COLUMNAS.map((c) => ({
  titulo: c.titulo,
  tipo: c.tipo,
  ancho: c.ancho ?? 18,
}));

export interface ExporteDeLeads {
  nombreDeArchivo: string;
  tipoDeContenido: string;
  total: number;
  cuerpo: Readable;
}

/** El exporte de leads en CSV o Excel, igual que los demás (BOM, `;`, coma decimal), con los filtros del listado. */
@Injectable()
export class LeadExportService {
  constructor(
    private readonly consultas: LeadQueriesService,
    private readonly config: ConfigService,
  ) {}

  async preparar(
    filtros: QueryLeadFiltersDto,
    formato: ExportFormat,
    userId: string,
    signal?: AbortSignal,
  ): Promise<ExporteDeLeads> {
    const maximo = this.maximo();
    const primero = await this.consultas.lote(filtros, userId, 0);
    if (primero.total > maximo) {
      throw new BadRequestException(
        `El exporte tiene ${primero.total} filas y el máximo es ${maximo}. Acotá los filtros (por ejemplo, el rango de fechas).`,
      );
    }
    const lotes = this.lotes(filtros, userId, primero, signal);
    const cuerpo =
      formato === ExportFormat.CSV
        ? streamCsv(ENCABEZADOS, lotes)
        : this.xlsx(lotes, signal);
    return {
      nombreDeArchivo: `leads-${diaArgentino()}.${formato}`,
      tipoDeContenido:
        formato === ExportFormat.CSV
          ? 'text/csv; charset=utf-8'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      total: primero.total,
      cuerpo,
    };
  }

  private maximo(): number {
    const valor = Number(this.config.get('EXPORT_MAX_ROWS'));
    return Number.isInteger(valor) && valor > 0 ? valor : MAXIMO_POR_DEFECTO;
  }

  private async *lotes(
    filtros: QueryLeadFiltersDto,
    userId: string,
    primero: { filas: Lead[]; total: number },
    signal?: AbortSignal,
  ): AsyncGenerator<Celda[][]> {
    let lote = primero;
    let desde = 0;
    for (;;) {
      if (lote.filas.length > 0) {
        yield lote.filas.map((f) => COLUMNAS.map((c) => c.valor(f)));
      }
      desde += LOTE_DE_EXPORTE;
      if (lote.filas.length === 0 || desde >= lote.total || signal?.aborted) {
        return;
      }
      lote = await this.consultas.lote(filtros, userId, desde);
    }
  }

  private xlsx(
    lotes: AsyncIterable<Celda[][]>,
    signal?: AbortSignal,
  ): Readable {
    const salida = new PassThrough();
    escribirXlsx(salida, ENCABEZADOS, lotes, signal).catch((error: unknown) => {
      salida.destroy(error instanceof Error ? error : undefined);
    });
    return salida;
  }
}
