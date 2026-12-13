import {
  ProcessHealth,
  ProcessName,
  ProcessRunStatus,
} from './process-catalog';
import {
  cortesDelServidor,
  evaluarSalud,
  proximaEsperada,
  vigenteConSinTrabajo,
} from './process-health';

const AHORA = new Date('2026-11-03T12:00:00Z');
const haceSeg = (s: number) => new Date(AHORA.getTime() - s * 1000);
// FLEET_PLANNER_DAILY corre cada hora: período 3600 s, atraso a partir de 5400 s.
const P = ProcessName.FLEET_PLANNER_DAILY;

describe('evaluarSalud', () => {
  it('sin corridas es never', () => {
    expect(evaluarSalud(null, P, AHORA, 30)).toBe(ProcessHealth.NEVER);
  });

  it.each([
    [5400, ProcessHealth.OK],
    [5401, ProcessHealth.LATE],
  ])(
    'una corrida ok de hace %i s es %s (el borde de 1,5 períodos no es atraso)',
    (seg, esperado) => {
      expect(
        evaluarSalud(
          { status: ProcessRunStatus.OK, startedAt: haceSeg(seg) },
          P,
          AHORA,
          30,
        ),
      ).toBe(esperado);
    },
  );

  it('una parcial a tiempo es partial y una atrasada es late', () => {
    const u = (seg: number) => ({
      status: ProcessRunStatus.PARTIAL,
      startedAt: haceSeg(seg),
    });
    expect(evaluarSalud(u(60), P, AHORA, 30)).toBe(ProcessHealth.PARTIAL);
    expect(evaluarSalud(u(6000), P, AHORA, 30)).toBe(ProcessHealth.LATE);
  });

  it('una fallida es failed aunque esté atrasada', () => {
    expect(
      evaluarSalud(
        { status: ProcessRunStatus.FAILED, startedAt: haceSeg(99999) },
        P,
        AHORA,
        30,
      ),
    ).toBe(ProcessHealth.FAILED);
  });

  it.each([
    [1800, ProcessHealth.RUNNING],
    [1801, ProcessHealth.STUCK],
  ])(
    'una corrida running hace %i s con máximo de 30 min es %s',
    (seg, esperado) => {
      expect(
        evaluarSalud(
          { status: ProcessRunStatus.RUNNING, startedAt: haceSeg(seg) },
          P,
          AHORA,
          30,
        ),
      ).toBe(esperado);
    },
  );

  it('un proceso de alta frecuencia se espera según su período de registro', () => {
    // dispatch_tick corre cada 15 s pero se registra cada 5 min: atraso a los 450 s.
    const u = (seg: number) => ({
      status: ProcessRunStatus.OK,
      startedAt: haceSeg(seg),
    });
    expect(evaluarSalud(u(450), ProcessName.DISPATCH_TICK, AHORA, 30)).toBe(
      ProcessHealth.OK,
    );
    expect(evaluarSalud(u(451), ProcessName.DISPATCH_TICK, AHORA, 30)).toBe(
      ProcessHealth.LATE,
    );
  });

  describe('cortes del servidor', () => {
    const t = (min: number) => new Date(AHORA.getTime() + min * 60_000);

    it('un hueco de más de 15 minutos es un corte; el borde exacto no', () => {
      expect(cortesDelServidor([t(0), t(5), t(20)])).toEqual([]);
      expect(cortesDelServidor([t(0), t(5), t(20.01)])).toEqual([
        { desde: t(5), hasta: t(20.01) },
      ]);
    });

    it('detecta varios cortes, en cualquier orden de entrada, del más viejo al más nuevo', () => {
      expect(cortesDelServidor([t(100), t(0), t(5), t(60), t(65)])).toEqual([
        { desde: t(5), hasta: t(60) },
        { desde: t(65), hasta: t(100) },
      ]);
    });

    it('con una sola corrida (primera vida del sistema) no hay corte', () => {
      expect(cortesDelServidor([t(0)])).toEqual([]);
      expect(cortesDelServidor([])).toEqual([]);
    });

    it('el atraso cuenta el tiempo de servidor prendido, sin el corte', () => {
      const ok = (seg: number) => ({
        status: ProcessRunStatus.OK,
        startedAt: haceSeg(seg),
      });
      const corte = (desde: number, hasta: number) => [
        { desde: haceSeg(desde), hasta: haceSeg(hasta) },
      ];
      // Corrió hace 10 h, justo antes de apagarse; el servidor volvió hace 60 s: no es atraso.
      expect(evaluarSalud(ok(36000), P, AHORA, 30, corte(36000, 60))).toBe(
        ProcessHealth.OK,
      );
      // Volvió hace 5401 s: lleva más de 1,5 períodos prendido sin correr.
      expect(evaluarSalud(ok(36000), P, AHORA, 30, corte(36000, 5401))).toBe(
        ProcessHealth.LATE,
      );
      // En el borde exacto no es atraso.
      expect(evaluarSalud(ok(36000), P, AHORA, 30, corte(36000, 5400))).toBe(
        ProcessHealth.OK,
      );
      // Un corte anterior a la última corrida no cambia nada.
      expect(evaluarSalud(ok(6000), P, AHORA, 30, corte(40000, 20000))).toBe(
        ProcessHealth.LATE,
      );
    });

    it('apagado todas las noches, un proceso diario que no corre igual termina avisando', () => {
      const HORA_SEG = 3600;
      const diario = ProcessName.COMPANY_TRIAL_WATCH;
      // Prendido 10 h y apagado 14 h por día; la última corrida fue al apagarse por primera vez.
      const trasNoches = (noches: number) => {
        const cortes = Array.from({ length: noches }, (_, i) => ({
          desde: haceSeg((noches - i) * 24 * HORA_SEG),
          hasta: haceSeg(((noches - i) * 24 - 14) * HORA_SEG),
        }));
        return evaluarSalud(
          { status: ProcessRunStatus.OK, startedAt: cortes[0].desde },
          diario,
          AHORA,
          30,
          cortes,
        );
      };
      expect(trasNoches(3)).toBe(ProcessHealth.OK);
      expect(trasNoches(4)).toBe(ProcessHealth.LATE);
    });

    it('un corte no esconde una falla ni un proceso trabado', () => {
      expect(
        evaluarSalud(
          { status: ProcessRunStatus.FAILED, startedAt: haceSeg(36000) },
          P,
          AHORA,
          30,
          [{ desde: haceSeg(30000), hasta: haceSeg(60) }],
        ),
      ).toBe(ProcessHealth.FAILED);
      expect(
        evaluarSalud(
          { status: ProcessRunStatus.RUNNING, startedAt: haceSeg(3600) },
          P,
          AHORA,
          30,
          [{ desde: haceSeg(30000), hasta: haceSeg(60) }],
        ),
      ).toBe(ProcessHealth.STUCK);
    });
  });

  describe('vigenteConSinTrabajo', () => {
    const falla = { status: ProcessRunStatus.FAILED, startedAt: haceSeg(1000) };

    it('una idle posterior resuelve la falla con la hora de esa corrida', () => {
      expect(vigenteConSinTrabajo(falla, haceSeg(500))).toEqual({
        status: ProcessRunStatus.OK,
        startedAt: haceSeg(500),
      });
    });

    it('una idle anterior (o a la misma hora) o ninguna la deja como está', () => {
      expect(vigenteConSinTrabajo(falla, haceSeg(2000))).toBe(falla);
      expect(vigenteConSinTrabajo(falla, haceSeg(1000))).toBe(falla);
      expect(vigenteConSinTrabajo(falla, null)).toBe(falla);
    });

    it('no toca lo que no es una falla', () => {
      const ok = { status: ProcessRunStatus.PARTIAL, startedAt: haceSeg(1000) };
      expect(vigenteConSinTrabajo(ok, haceSeg(500))).toBe(ok);
    });
  });

  it('la próxima corrida esperada es el inicio más el período', () => {
    expect(proximaEsperada(haceSeg(0), P).toISOString()).toBe(
      '2026-11-03T13:00:00.000Z',
    );
  });
});
