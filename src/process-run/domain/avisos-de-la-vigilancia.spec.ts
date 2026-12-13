import {
  avisoDelCorte,
  duracionEnPalabras,
  horaArgentina,
  resumenDeAlertas,
} from './avisos-de-la-vigilancia';

describe('avisos de la vigilancia', () => {
  it.each([
    [0, '0 minutos'],
    [60_000, '1 minuto'],
    [45 * 60_000, '45 minutos'],
    [3600_000, '1 hora'],
    [10 * 3600_000 + 5 * 60_000, '10 horas y 5 minutos'],
    [26 * 3600_000, '1 día y 2 horas'],
    [2 * 86_400_000, '2 días'],
  ])('la duración de %i ms es «%s»', (ms, texto) => {
    expect(duracionEnPalabras(ms)).toBe(texto);
  });

  it('la hora argentina es UTC-3 todo el año', () => {
    expect(horaArgentina(new Date('2026-01-01T02:30:00Z'))).toBe(
      '31/12/2025 23:30',
    );
    expect(horaArgentina(new Date('2026-07-01T15:00:00Z'))).toBe(
      '01/07/2026 12:00',
    );
  });

  it('el aviso del corte lleva la clave del instante en que empezó', () => {
    const aviso = avisoDelCorte({
      desde: new Date('2026-11-03T02:00:00Z'),
      hasta: new Date('2026-11-03T12:00:00Z'),
    });
    expect(aviso.dedupeKey).toBe('server-gap:2026-11-03T02:00:00.000Z');
    expect(aviso.body).toContain('10 horas');
  });

  it('el resumen lleva la cantidad, hasta 8 nombres y «y N más»', () => {
    const alertas = Array.from({ length: 11 }, (_, i) => ({
      dedupeKey: `k${i}`,
      nombre: `Proceso ${i}`,
      proceso: `p${i}`,
    }));
    const r = resumenDeAlertas(alertas, '2026-11-03');
    expect(r.title).toBe('Procesos automáticos: 11 avisos');
    expect(r.body).toContain('Proceso 7');
    expect(r.body).not.toContain('Proceso 8');
    expect(r.body).toContain('; y 3 más.');
    expect(r.link).toEqual({ entity: 'process-run', id: 'p0' });
  });

  it('la clave del resumen no depende del orden y cambia con el conjunto', () => {
    const a = (k: string) => ({ dedupeKey: k, nombre: k, proceso: k });
    const uno = resumenDeAlertas(
      [a('x'), a('y'), a('z'), a('w')],
      '2026-11-03',
    );
    const otro = resumenDeAlertas(
      [a('w'), a('z'), a('y'), a('x')],
      '2026-11-03',
    );
    const distinto = resumenDeAlertas(
      [a('x'), a('y'), a('z'), a('v')],
      '2026-11-03',
    );
    expect(uno.dedupeKey).toBe(otro.dedupeKey);
    expect(uno.dedupeKey).not.toBe(distinto.dedupeKey);
  });
});
