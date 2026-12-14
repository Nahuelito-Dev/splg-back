/** Los temas en que la bandeja agrupa los avisos (`category` en la v3). */
export const CATEGORIAS_DE_AVISO = [
  'processes',
  'leads',
  'support',
  'companies',
  'integrations',
  'operations',
] as const;

export type CategoriaDeAviso = (typeof CATEGORIAS_DE_AVISO)[number];

/** La categoría de lo que no tiene una propia: el negocio de una empresa y todo tipo desconocido. */
export const CATEGORIA_POR_OMISION: CategoriaDeAviso = 'operations';

/**
 * A qué tema pertenece cada tipo de aviso (`kind`). Registro cerrado: un tipo
 * nuevo que se emite en el código tiene que entrar acá (lo verifica
 * `categorias-de-avisos.spec.ts`). Un tipo que no figura, por ejemplo uno que
 * quedó en la base de una versión vieja, cuenta como `operations`.
 */
export const CATEGORIA_POR_TIPO: Readonly<Record<string, CategoriaDeAviso>> = {
  // Procesos automáticos y salud del servidor.
  process_run_alert: 'processes',
  process_circuit_open: 'processes',
  server_gap: 'processes',

  // Leads de la web comercial.
  lead_created: 'leads',
  lead_resubmitted: 'leads',
  lead_untouched: 'leads',

  // Soporte: acceso de la plataforma a una empresa y tickets.
  support_access_requested: 'support',
  support_emergency_opened: 'support',
  support_access_auto_approved: 'support',
  support_ticket_created: 'support',
  support_ticket_replied: 'support',
  support_ticket_resolved: 'support',
  support_ticket_closing_soon: 'support',
  support_ticket_response_overdue: 'support',

  // Empresas: ciclo de vida, módulos y administradores.
  company_trial_ending: 'companies',
  company_trial_ended: 'companies',
  company_without_admin: 'companies',
  platform_admin_change: 'companies',
  platform_module_changed: 'companies',
  platform_company_ownership_changed: 'companies',

  // Proveedores externos: lector de documentos y Mercado Pago.
  document_reading_budget_reached: 'integrations',
  payment_lookup_failed: 'integrations',
  payment_alert_unprocessed: 'integrations',
  integration_down: 'integrations',
  integration_recovered: 'integrations',

  // Lo de negocio de cada empresa.
  chat_attachment_blocked: 'operations',
  chat_mention: 'operations',
  claim_created: 'operations',
  car_patent_mismatch: 'operations',
  cylinder_dispatch_blocked: 'operations',
  cylinder_recovery_escalated: 'operations',
  document_reading_notice: 'operations',
  document_reading_proposal: 'operations',
  driver_cash_unreported: 'operations',
  empties_shortfall: 'operations',
  employee_document_missing: 'operations',
  fleet_document_due: 'operations',
  fleet_document_expired: 'operations',
  incident_created: 'operations',
  insurance_installment_due: 'operations',
  insurance_installment_overdue: 'operations',
  insurance_policy_expiring: 'operations',
  maintenance_escalated: 'operations',
  maintenance_window_agreed: 'operations',
  order_failed_visit_needs_admin: 'operations',
  order_no_drivers: 'operations',
  order_revisit_changed_by_customer: 'operations',
  payment_chargeback: 'operations',
  payment_chargeback_opened: 'operations',
  payment_chargeback_resolved: 'operations',
  payment_chargeback_review: 'operations',
  payment_duplicate: 'operations',
  payment_fraud_alert: 'operations',
  payment_in_mediation: 'operations',
  payment_needs_review: 'operations',
  payment_refunded: 'operations',
  payment_without_attempt: 'operations',
  refund_failed: 'operations',
  route_batch_exhausted: 'operations',
  route_plan_no_vehicles: 'operations',
  route_sheet_auto_confirm_failed: 'operations',
  route_sheet_not_started: 'operations',
  route_sheet_order_rescheduled: 'operations',
  route_sheet_reschedule_failed: 'operations',
  route_sheet_reschedule_needs_admin: 'operations',
  route_sheet_stop_requeued: 'operations',
  sales_cash_unsettled: 'operations',
  traffic_fine_due: 'operations',
  traffic_fine_overdue: 'operations',
  vehicle_grounded_expired: 'operations',
};

export function categoriaDelAviso(kind: string): CategoriaDeAviso {
  return CATEGORIA_POR_TIPO[kind] ?? CATEGORIA_POR_OMISION;
}

export function esCategoriaDeAviso(valor: unknown): valor is CategoriaDeAviso {
  return (
    typeof valor === 'string' &&
    (CATEGORIAS_DE_AVISO as readonly string[]).includes(valor)
  );
}

/**
 * Los tipos que figuran en una categoría. La de omisión también incluye lo que
 * no figura en el registro, así que para filtrar se usa su complemento.
 */
export function tiposDeLaCategoria(categoria: CategoriaDeAviso): string[] {
  return Object.entries(CATEGORIA_POR_TIPO)
    .filter(([, c]) => c === categoria)
    .map(([tipo]) => tipo);
}

/** Todos los tipos clasificados fuera de la categoría de omisión. */
export function tiposFueraDeLaOmision(): string[] {
  return Object.entries(CATEGORIA_POR_TIPO)
    .filter(([, c]) => c !== CATEGORIA_POR_OMISION)
    .map(([tipo]) => tipo);
}

/** Cada categoría en 0: la forma de `byCategory` cuando no hay avisos. */
export function contadoresVacios(): Record<CategoriaDeAviso, number> {
  return Object.fromEntries(CATEGORIAS_DE_AVISO.map((c) => [c, 0])) as Record<
    CategoriaDeAviso,
    number
  >;
}
