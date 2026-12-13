import { registerAs } from '@nestjs/config';

export interface ConfiguracionDeLeads {
  /** Secreto con el que la landing firma el alta; sin él el alta pública responde 503. */
  ingestSecret: string | null;
  /** Casillas que reciben el aviso de un lead nuevo; vacío: los administradores generales. */
  notifyEmails: string[];
}

/**
 * Los leads de OrixTech: `LEADS_INGEST_SECRET` y `LEADS_NOTIFY_EMAIL` (una o
 * varias casillas separadas por coma). Se lee con `ConfigService.get('leads')`.
 */
export function leerConfiguracionDeLeads(
  env: Record<string, string | undefined>,
): ConfiguracionDeLeads {
  const secreto = env.LEADS_INGEST_SECRET?.trim();
  const casillas = (env.LEADS_NOTIFY_EMAIL ?? '')
    .split(',')
    .map((c) => c.trim().toLowerCase())
    .filter((c) => c !== '');
  return {
    ingestSecret: secreto ? secreto : null,
    notifyEmails: [...new Set(casillas)],
  };
}

export const leadsConfig = registerAs('leads', () =>
  leerConfiguracionDeLeads(process.env),
);
