import {
  decidirConversionPorAlta,
  decidirTransicion,
  MotivoDeRechazo,
  type PedidoDeTransicion,
} from './lead-status.machine';
import { LeadDiscardReason, LeadStatus } from './lead.enums';

const { NEW, IN_REVIEW, CONTACTED, IN_PROGRESS, WON, CUSTOMER, DISCARDED } =
  LeadStatus;

const CAMINO = [NEW, IN_REVIEW, CONTACTED, IN_PROGRESS, WON] as const;

function pedir(
  desde: LeadStatus,
  hacia: LeadStatus,
  resto: Partial<PedidoDeTransicion> = {},
) {
  return decidirTransicion({ desde, hacia, ...resto });
}

describe('máquina de estados del lead', () => {
  describe('avance', () => {
    const adelante: Array<[LeadStatus, LeadStatus]> = [];
    CAMINO.forEach((desde, i) =>
      CAMINO.slice(i + 1).forEach((hacia) => adelante.push([desde, hacia])),
    );

    it.each(adelante)(
      '%s → %s (un paso o un salto adelante) se permite',
      (desde, hacia) => {
        expect(pedir(desde, hacia)).toEqual({
          permitida: true,
          discardReason: null,
          discardNote: null,
          note: null,
        });
      },
    );

    const atras: Array<[LeadStatus, LeadStatus]> = [];
    CAMINO.forEach((desde, i) =>
      CAMINO.slice(0, i).forEach((hacia) => atras.push([desde, hacia])),
    );

    it.each(atras)('%s → %s (retroceder) se rechaza', (desde, hacia) => {
      expect(pedir(desde, hacia)).toEqual({
        permitida: false,
        motivo: MotivoDeRechazo.TRANSICION_INVALIDA,
      });
    });

    it.each([...CAMINO])('%s → %s (el mismo estado) se rechaza', (estado) => {
      expect(pedir(estado, estado)).toEqual({
        permitida: false,
        motivo: MotivoDeRechazo.YA_ESTA_EN_ESE_ESTADO,
      });
    });

    it('guarda la nota que viene con el cambio, sin espacios de más', () => {
      expect(pedir(NEW, CONTACTED, { note: '  lo llamé  ' })).toMatchObject({
        permitida: true,
        note: 'lo llamé',
      });
    });
  });

  describe('customer', () => {
    it.each([...CAMINO])(
      '%s → customer se permite sólo para la alta guiada',
      (desde) => {
        expect(decidirConversionPorAlta(desde)).toEqual({ permitida: true });
      },
    );

    it.each([
      [DISCARDED, MotivoDeRechazo.NO_CONVERTIBLE],
      [CUSTOMER, MotivoDeRechazo.CLIENTE_ES_FINAL],
    ])('la alta guiada rechaza %s', (desde, motivo) => {
      expect(decidirConversionPorAlta(desde)).toEqual({
        permitida: false,
        motivo,
      });
    });

    it.each([...CAMINO, DISCARDED])(
      '%s → customer no se pone a mano',
      (desde) => {
        expect(pedir(desde, CUSTOMER)).toEqual({
          permitida: false,
          motivo: MotivoDeRechazo.CLIENTE_NO_SE_PONE_A_MANO,
        });
      },
    );

    it.each([...CAMINO, DISCARDED])('customer → %s es final', (hacia) => {
      expect(
        pedir(CUSTOMER, hacia, {
          discardReason: LeadDiscardReason.NOT_INTERESTED,
          note: 'x',
        }),
      ).toEqual({
        permitida: false,
        motivo: MotivoDeRechazo.CLIENTE_ES_FINAL,
      });
    });
  });

  describe('descartar', () => {
    it.each([...CAMINO])('%s → discarded con motivo se permite', (desde) => {
      expect(
        pedir(desde, DISCARDED, {
          discardReason: LeadDiscardReason.NO_BUDGET,
        }),
      ).toEqual({
        permitida: true,
        discardReason: LeadDiscardReason.NO_BUDGET,
        discardNote: null,
        note: null,
      });
    });

    it('sin motivo se rechaza', () => {
      expect(pedir(NEW, DISCARDED)).toEqual({
        permitida: false,
        motivo: MotivoDeRechazo.FALTA_MOTIVO_DE_DESCARTE,
      });
    });

    it('con el motivo «other» pide la explicación', () => {
      expect(
        pedir(NEW, DISCARDED, { discardReason: LeadDiscardReason.OTHER }),
      ).toEqual({
        permitida: false,
        motivo: MotivoDeRechazo.FALTA_NOTA_DEL_DESCARTE,
      });
      expect(
        pedir(NEW, DISCARDED, {
          discardReason: LeadDiscardReason.OTHER,
          discardNote: '   ',
        }),
      ).toMatchObject({ permitida: false });
    });

    it('con «other» y explicación se permite y la guarda', () => {
      expect(
        pedir(WON, DISCARDED, {
          discardReason: LeadDiscardReason.OTHER,
          discardNote: ' cerró el negocio ',
        }),
      ).toMatchObject({
        permitida: true,
        discardReason: LeadDiscardReason.OTHER,
        discardNote: 'cerró el negocio',
      });
    });

    it('discarded → discarded se rechaza', () => {
      expect(
        pedir(DISCARDED, DISCARDED, {
          discardReason: LeadDiscardReason.DUPLICATE,
        }),
      ).toEqual({
        permitida: false,
        motivo: MotivoDeRechazo.YA_ESTA_EN_ESE_ESTADO,
      });
    });
  });

  describe('reabrir', () => {
    it('discarded → in_review con nota se permite y limpia el motivo', () => {
      expect(
        pedir(DISCARDED, IN_REVIEW, { note: 'Volvió a escribir' }),
      ).toEqual({
        permitida: true,
        discardReason: null,
        discardNote: null,
        note: 'Volvió a escribir',
      });
    });

    it('sin nota se rechaza', () => {
      expect(pedir(DISCARDED, IN_REVIEW)).toEqual({
        permitida: false,
        motivo: MotivoDeRechazo.FALTA_NOTA_AL_REABRIR,
      });
      expect(pedir(DISCARDED, IN_REVIEW, { note: '  ' })).toMatchObject({
        permitida: false,
        motivo: MotivoDeRechazo.FALTA_NOTA_AL_REABRIR,
      });
    });

    it.each([NEW, CONTACTED, IN_PROGRESS, WON])(
      'discarded → %s no se permite: sólo se reabre en revisión',
      (hacia) => {
        expect(pedir(DISCARDED, hacia, { note: 'x' })).toEqual({
          permitida: false,
          motivo: MotivoDeRechazo.TRANSICION_INVALIDA,
        });
      },
    );
  });
});
