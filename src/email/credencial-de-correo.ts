import type { CredencialDeCorreo } from './ports/email-sender.port';

/**
 * Los datos que cada plantilla con credencial puede llevar en la cola. Es una
 * lista cerrada: el enlace de un solo uso se arma al enviar y nunca se guarda,
 * así que un llamador que intente persistir algo más (un `oobCode`, una URL, un
 * token) es rechazado antes del insert.
 */
export const PARAMS_DE_CREDENCIAL: Readonly<Record<string, readonly string[]>> =
  {
    'password-reset': ['email'],
    'email-verification': ['displayName'],
    'company-onboarding': ['displayName', 'companyName', 'slug'],
    'company-admin-access': ['displayName', 'companyName', 'slug'],
  };

const LARGO_MAXIMO_VALOR = 200;
const VALOR_SOSPECHOSO = /https?:\/\/|oobcode|apikey|[?&]mode=/i;
/** Una tira larga sin espacios de letras, números y signos de token (JWT, base64, hex): no es un nombre ni un correo. */
const TIRA_OPACA = /[A-Za-z0-9_\-+/=.]{32,}/;
/** El dato `email` tiene que ser un correo y nada más. */
const FORMA_DE_CORREO = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** El dato `slug` es el de una distribuidora (público, va en la dirección de su ingreso). */
const FORMA_DE_SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const LARGO_MAXIMO_SLUG = 60;

/**
 * Si un dato puede guardarse en la cola: un texto corto que no parece un enlace
 * ni un token. `email` y `slug` se juzgan por su forma exacta.
 */
export function esDatoDeCredencialValido(
  clave: string,
  valor: unknown,
): boolean {
  if (typeof valor !== 'string' || valor.length > LARGO_MAXIMO_VALOR) {
    return false;
  }
  if (clave === 'email') return FORMA_DE_CORREO.test(valor);
  if (clave === 'slug') {
    return valor.length <= LARGO_MAXIMO_SLUG && FORMA_DE_SLUG.test(valor);
  }
  return !VALOR_SOSPECHOSO.test(valor) && !TIRA_OPACA.test(valor);
}

/** Lanza si la credencial no es de una plantilla conocida o trae algo que no corresponde. */
export function validarCredencial(credencial: CredencialDeCorreo): void {
  const permitidas = Object.hasOwn(PARAMS_DE_CREDENCIAL, credencial.template)
    ? PARAMS_DE_CREDENCIAL[credencial.template]
    : undefined;
  if (!permitidas) {
    throw new Error(
      `La plantilla "${credencial.template}" no está habilitada para llevar credencial`,
    );
  }
  for (const [clave, valor] of Object.entries(credencial.params)) {
    if (!permitidas.includes(clave)) {
      throw new Error(
        `El dato "${clave}" no puede guardarse en un correo con credencial`,
      );
    }
    if (typeof valor !== 'string' || valor.length > LARGO_MAXIMO_VALOR) {
      throw new Error(`El dato "${clave}" tiene que ser un texto corto`);
    }
    if (
      VALOR_SOSPECHOSO.test(valor) ||
      !esDatoDeCredencialValido(clave, valor)
    ) {
      throw new Error(
        `El dato "${clave}" parece un enlace o un token: no se guarda`,
      );
    }
  }
}
