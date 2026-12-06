/** De dónde llegó el lead. Los valores son los del enum `lead_source` de la base. */
export enum LeadSource {
  LANDING_FORM = 'landing_form',
  WHATSAPP = 'whatsapp',
  MANUAL = 'manual',
}

/** Estados del lead (`lead_status`). */
export enum LeadStatus {
  NEW = 'new',
  IN_REVIEW = 'in_review',
  CONTACTED = 'contacted',
  IN_PROGRESS = 'in_progress',
  WON = 'won',
  CUSTOMER = 'customer',
  DISCARDED = 'discarded',
}

/** Por qué se descartó un lead (`lead_discard_reason`). */
export enum LeadDiscardReason {
  NOT_INTERESTED = 'not_interested',
  NO_BUDGET = 'no_budget',
  DUPLICATE = 'duplicate',
  UNREACHABLE = 'unreachable',
  OUT_OF_SCOPE = 'out_of_scope',
  OTHER = 'other',
}

/** Tipos de renglón del historial (`lead_event_type`). */
export enum LeadEventType {
  CREATED = 'created',
  STATUS_CHANGED = 'status_changed',
  NOTE = 'note',
  ASSIGNED = 'assigned',
  WHATSAPP_IN = 'whatsapp_in',
  FORM_RESUBMITTED = 'form_resubmitted',
  CONVERTED = 'converted',
}

/** Cómo terminó un envío del formulario público. */
export enum LeadIngestOutcome {
  CREATED = 'created',
  RESUBMITTED = 'resubmitted',
}

/** Estados en los que el lead sigue abierto: se puede editar y un formulario repetido se suma a él. */
export const ESTADOS_ABIERTOS: readonly LeadStatus[] = [
  LeadStatus.NEW,
  LeadStatus.IN_REVIEW,
  LeadStatus.CONTACTED,
  LeadStatus.IN_PROGRESS,
  LeadStatus.WON,
];

export function estaAbierto(status: LeadStatus): boolean {
  return ESTADOS_ABIERTOS.includes(status);
}
