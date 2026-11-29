import { SetMetadata } from '@nestjs/common';

export const SOLO_IDENTIDAD_FIREBASE_KEY = 'soloIdentidadFirebase';

/**
 * El `AuthGuard` verifica el token pero no exige que la cuenta exista en la
 * base: si no hay usuario, la request sigue con `request.tokenDeAcceso` y sin
 * `request.user`, y el handler decide qué hacer (`POST /v3/auth/session` para
 * contestar `ONBOARDING_REQUIRED`, `POST /v3/auth/registro/google` para dar de
 * alta la cuenta).
 *
 * Con usuario en la base, el guard funciona igual que siempre (rol, bloqueo y
 * tenant). Se marca el método, nunca la clase: ninguna otra ruta acepta un
 * token sin usuario (401 `USER_NOT_FOUND`).
 */
export const SoloIdentidadFirebase = () =>
  SetMetadata(SOLO_IDENTIDAD_FIREBASE_KEY, true);
