import { LeadDiscardReason, LeadStatus } from './lead.enums';

/** Orden del camino feliz: sólo se avanza, de a un paso o saltando hacia adelante. */
const ORDEN: Readonly<Partial<Record<LeadStatus, number>>> = {
  [LeadStatus.NEW]: 0,
  [LeadStatus.IN_REVIEW]: 1,
  [LeadStatus.CONTACTED]: 2,
  [LeadStatus.IN_PROGRESS]: 3,
  [LeadStatus.WON]: 4,
};

export interface PedidoDeTransicion {
  desde: LeadStatus;
  hacia: LeadStatus;
  note?: string | null;
  discardReason?: LeadDiscardReason | null;
  discardNote?: string | null;
}

/** Por qué una transición no se hace (cada uno tiene su código HTTP en la capa web). */
export enum MotivoDeRechazo {
  /** `customer` lo marca la alta guiada, no una persona. */
  CLIENTE_NO_SE_PONE_A_MANO = 'customer_not_manual',
  /** `customer` es final. */
  CLIENTE_ES_FINAL = 'customer_is_final',
  YA_ESTA_EN_ESE_ESTADO = 'unchanged',
  TRANSICION_INVALIDA = 'invalid',
  FALTA_MOTIVO_DE_DESCARTE = 'discard_reason_required',
  FALTA_NOTA_DEL_DESCARTE = 'discard_note_required',
  FALTA_NOTA_AL_REABRIR = 'reopen_note_required',
  NO_CONVERTIBLE = 'not_convertible',
}

/**
 * La única transición hacia `customer`: la ejecuta la alta guiada dentro de
 * su propia transacción. No se expone en el cambio manual de estado.
 */
export function decidirConversionPorAlta(
  desde: LeadStatus,
): { permitida: true } | { permitida: false; motivo: MotivoDeRechazo } {
  if (desde === LeadStatus.CUSTOMER) {
    return { permitida: false, motivo: MotivoDeRechazo.CLIENTE_ES_FINAL };
  }
  if (desde === LeadStatus.DISCARDED) {
    return { permitida: false, motivo: MotivoDeRechazo.NO_CONVERTIBLE };
  }
  return { permitida: true };
}

export type ResultadoDeTransicion =
  | {
      permitida: true;
      /** Lo que queda en el lead tras la transición. */
      discardReason: LeadDiscardReason | null;
      discardNote: string | null;
      note: string | null;
    }
  | { permitida: false; motivo: MotivoDeRechazo };

function texto(valor: string | null | undefined): string | null {
  const limpio = valor?.trim();
  return limpio ? limpio : null;
}

/**
 * La máquina de estados del lead (LEADS.md §2): avanza hacia adelante, se
 * descarta con motivo desde cualquier estado abierto y se reabre desde
 * `discarded` sólo a `in_review` con una nota. `customer` no se pone a mano y
 * es final. Pura: devuelve la decisión, no lanza.
 */
export function decidirTransicion(
  pedido: PedidoDeTransicion,
): ResultadoDeTransicion {
  const { desde, hacia } = pedido;
  const rechazo = (motivo: MotivoDeRechazo): ResultadoDeTransicion => ({
    permitida: false,
    motivo,
  });
  const nota = texto(pedido.note);

  if (hacia === LeadStatus.CUSTOMER) {
    return rechazo(MotivoDeRechazo.CLIENTE_NO_SE_PONE_A_MANO);
  }
  if (desde === LeadStatus.CUSTOMER) {
    return rechazo(MotivoDeRechazo.CLIENTE_ES_FINAL);
  }
  if (desde === hacia) return rechazo(MotivoDeRechazo.YA_ESTA_EN_ESE_ESTADO);

  if (hacia === LeadStatus.DISCARDED) {
    if (!pedido.discardReason) {
      return rechazo(MotivoDeRechazo.FALTA_MOTIVO_DE_DESCARTE);
    }
    const detalle = texto(pedido.discardNote);
    if (pedido.discardReason === LeadDiscardReason.OTHER && !detalle) {
      return rechazo(MotivoDeRechazo.FALTA_NOTA_DEL_DESCARTE);
    }
    return {
      permitida: true,
      discardReason: pedido.discardReason,
      discardNote: detalle,
      note: nota,
    };
  }

  if (desde === LeadStatus.DISCARDED) {
    if (hacia !== LeadStatus.IN_REVIEW) {
      return rechazo(MotivoDeRechazo.TRANSICION_INVALIDA);
    }
    if (!nota) return rechazo(MotivoDeRechazo.FALTA_NOTA_AL_REABRIR);
    return {
      permitida: true,
      discardReason: null,
      discardNote: null,
      note: nota,
    };
  }

  const origen = ORDEN[desde];
  const destino = ORDEN[hacia];
  if (origen === undefined || destino === undefined || destino <= origen) {
    return rechazo(MotivoDeRechazo.TRANSICION_INVALIDA);
  }
  return {
    permitida: true,
    discardReason: null,
    discardNote: null,
    note: nota,
  };
}
