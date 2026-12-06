import type { ConfigService } from '@nestjs/config';
import { ExportFormat } from '../../exports/export.types';
import {
  LeadDiscardReason,
  LeadSource,
  LeadStatus,
} from '../domain/lead.enums';
import type { Lead } from '../entities/lead.entity';
import { LeadExportService } from './lead-export.service';
import type { LeadQueriesService } from './lead-queries.service';

function unLead(cambios: Partial<Lead> = {}): Lead {
  return {
    leadId: 'l1',
    source: LeadSource.LANDING_FORM,
    status: LeadStatus.DISCARDED,
    contactName: 'Laura; Gómez',
    companyName: '=HYPERLINK("x")',
    city: 'Posadas',
    driversCount: 4,
    ordersPerDay: null,
    email: 'l@a.com',
    phone: '+5493415551212',
    message: 'línea 1\nlínea 2',
    assignee: { fullName: 'Soporte' },
    discardReason: LeadDiscardReason.NO_BUDGET,
    createdAt: new Date('2026-12-01T15:00:00Z'),
    lastActivityAt: new Date('2026-12-02T15:00:00Z'),
    ...cambios,
  } as unknown as Lead;
}

async function leer(flujo: NodeJS.ReadableStream): Promise<Buffer> {
  const partes: Buffer[] = [];
  for await (const p of flujo) partes.push(Buffer.from(p as Buffer));
  return Buffer.concat(partes);
}

function montar(lotes: Array<{ filas: Lead[]; total: number }>, tope?: number) {
  const consultas = {
    lote: jest.fn((_f: unknown, _u: string, desde: number) =>
      Promise.resolve(lotes[desde === 0 ? 0 : 1] ?? { filas: [], total: 0 }),
    ),
  };
  const config = { get: jest.fn(() => tope) };
  return {
    servicio: new LeadExportService(
      consultas as unknown as LeadQueriesService,
      config as unknown as ConfigService,
    ),
    consultas,
  };
}

describe('LeadExportService', () => {
  it('el CSV lleva BOM, `;` y los textos de la persona, y neutraliza las fórmulas', async () => {
    const m = montar([{ filas: [unLead()], total: 1 }]);
    const exporte = await m.servicio.preparar({}, ExportFormat.CSV, 'u1');
    const csv = (await leer(exporte.cuerpo)).toString('utf8');

    expect(exporte.total).toBe(1);
    expect(exporte.tipoDeContenido).toBe('text/csv; charset=utf-8');
    expect(exporte.nombreDeArchivo).toMatch(/^leads-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(csv.startsWith('﻿Alta;Estado;Origen;Nombre;')).toBe(true);
    expect(csv).toContain('Descartado;Formulario de la landing;"Laura; Gómez"');
    expect(csv).toContain('Sin presupuesto');
    expect(csv).toContain('Soporte');
    expect(csv).not.toContain(';=HYPERLINK');
  });

  it('en Excel devuelve un libro con el tipo de contenido de xlsx', async () => {
    const m = montar([{ filas: [unLead()], total: 1 }]);
    const exporte = await m.servicio.preparar({}, ExportFormat.XLSX, 'u1');
    const libro = await leer(exporte.cuerpo);
    expect(exporte.tipoDeContenido).toContain('spreadsheetml');
    expect(exporte.nombreDeArchivo.endsWith('.xlsx')).toBe(true);
    expect(libro.subarray(0, 2).toString()).toBe('PK');
  });

  it('con más filas que el tope responde 400 y no arma el archivo', async () => {
    const m = montar([{ filas: [unLead()], total: 6 }], 5);
    await expect(
      m.servicio.preparar({}, ExportFormat.CSV, 'u1'),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('lee por lotes hasta completar el total', async () => {
    const filas = Array.from({ length: 2 }, () => unLead({ message: 'hola' }));
    const m = montar([
      { filas, total: 502 },
      { filas, total: 502 },
    ]);
    const exporte = await m.servicio.preparar({}, ExportFormat.CSV, 'u1');
    const csv = (await leer(exporte.cuerpo)).toString('utf8');
    expect(csv.trim().split('\n')).toHaveLength(1 + 4);
    expect(m.consultas.lote).toHaveBeenCalledTimes(2);
    expect(m.consultas.lote.mock.calls[1][2]).toBe(500);
  });

  it('pasa los filtros del listado a cada lectura', async () => {
    const m = montar([{ filas: [], total: 0 }]);
    const filtros = { status: [LeadStatus.NEW] };
    await m.servicio.preparar(filtros, ExportFormat.CSV, 'u1');
    expect(m.consultas.lote).toHaveBeenCalledWith(filtros, 'u1', 0);
  });
});
