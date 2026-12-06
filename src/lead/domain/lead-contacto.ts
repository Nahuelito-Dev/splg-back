import { createHash } from 'node:crypto';

/** El correo en minúsculas y sin espacios en los extremos; `null` si queda vacío. */
export function normalizarCorreo(
  valor: string | null | undefined,
): string | null {
  const limpio = valor?.trim().toLowerCase();
  return limpio ? limpio : null;
}

const E164 = /^\+[1-9]\d{7,14}$/;
const LARGO_NACIONAL_AR = 10;

/** Saca el «15» de celular que va entre el área y el abonado (`341 15 5551212`). */
function sinQuince(nacional: string): string {
  if (nacional.length !== LARGO_NACIONAL_AR + 2) return nacional;
  for (const area of [2, 3, 4]) {
    if (nacional.slice(area, area + 2) === '15') {
      return nacional.slice(0, area) + nacional.slice(area + 2);
    }
  }
  return nacional;
}

/**
 * Teléfono a E.164. Un número argentino (con o sin `+54`, `9`, `0` inicial o
 * «15») queda como celular `+549` más 10 dígitos; uno con otro prefijo
 * internacional queda como vino, con sus dígitos. `null` si no se puede
 * llevar a E.164.
 */
export function normalizarTelefono(
  valor: string | null | undefined,
): string | null {
  const crudo = valor?.trim();
  if (!crudo) return null;
  const conMas = crudo.startsWith('+');
  let digitos = crudo.replace(/\D/g, '');
  if (conMas || digitos.startsWith('00')) {
    if (!conMas) digitos = digitos.slice(2);
    if (!digitos.startsWith('54')) {
      const internacional = `+${digitos}`;
      return E164.test(internacional) ? internacional : null;
    }
    digitos = digitos.slice(2);
    if (digitos.startsWith('9')) digitos = digitos.slice(1);
  } else if (
    digitos.startsWith('54') &&
    digitos.length > LARGO_NACIONAL_AR + 1
  ) {
    digitos = digitos.slice(2);
    if (digitos.startsWith('9')) digitos = digitos.slice(1);
  }
  digitos = digitos.replace(/^0+/, '');
  const nacional = sinQuince(digitos);
  if (nacional.length !== LARGO_NACIONAL_AR) return null;
  return `+549${nacional}`;
}

/**
 * La clave que agrupa los repetidos: el hash del correo o, si no hay, del
 * teléfono, ya normalizados. No es única.
 */
export function claveDeRepetidos(
  correo: string | null,
  telefono: string | null,
): string | null {
  const base = correo
    ? `email:${correo}`
    : telefono
      ? `phone:${telefono}`
      : null;
  return base ? createHash('sha256').update(base).digest('hex') : null;
}
