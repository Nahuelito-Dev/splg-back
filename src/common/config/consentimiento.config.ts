import { registerAs } from '@nestjs/config';

/** Versión vigente de los términos y de la política de privacidad (los legales publicados el 17/11/2026). */
export const VERSION_LEGAL_POR_DEFECTO = '2026-11-17';

export interface ConfiguracionDeConsentimiento {
  /** Versión vigente de los términos y condiciones. */
  termsVersion: string;
  /** Versión vigente de la política de privacidad. */
  privacyVersion: string;
}

/**
 * Las versiones vigentes de los documentos legales: `TERMS_VERSION` y
 * `PRIVACY_VERSION`. Un alta con consentimiento sólo vale si acepta estas
 * versiones. Se lee con `ConfigService.get('consentimiento')`.
 */
export function leerConfiguracionDeConsentimiento(
  env: Record<string, string | undefined>,
): ConfiguracionDeConsentimiento {
  const texto = (v: string | undefined): string | null => {
    const limpio = v?.trim();
    return limpio ? limpio : null;
  };
  return {
    termsVersion: texto(env.TERMS_VERSION) ?? VERSION_LEGAL_POR_DEFECTO,
    privacyVersion: texto(env.PRIVACY_VERSION) ?? VERSION_LEGAL_POR_DEFECTO,
  };
}

export const consentimientoConfig = registerAs('consentimiento', () =>
  leerConfiguracionDeConsentimiento(process.env),
);
