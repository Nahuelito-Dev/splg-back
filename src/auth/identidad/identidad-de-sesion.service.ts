import { Injectable, Logger } from '@nestjs/common';
import type { TokenDecodificado } from '../auth.service';
import { User } from '../../users/entities/user.entity';
import { UsersService, type PerfilDeSesion } from '../../users/users.service';

/**
 * A qué usuario de la base corresponde un token de Firebase ya verificado. Lo
 * usan el `AuthGuard` (HTTP) y `SocketIdentityService` (tiempo real): la regla
 * es una sola.
 *
 *  1. Por `firebase_uid`: el uid del token es la identidad.
 *  2. Respaldo por correo, **sólo** si el token trae `email_verified === true`
 *     y el usuario de ese correo todavía no tiene uid: se le guarda el del
 *     token (una vez) y desde ahí entra por el paso 1.
 *  3. En cualquier otro caso no hay identidad (`null`).
 *
 * Nunca se pisa un uid distinto: si el usuario del correo ya tiene otro uid, el
 * token es de otra cuenta de Firebase con el mismo correo y no entra. Sin el
 * correo verificado tampoco: cualquiera puede crear en Firebase una cuenta con
 * un correo ajeno, y vincularla sería entregarle la cuenta.
 *
 * Una falla de la base se propaga: no es «usuario inexistente».
 */
@Injectable()
export class IdentidadDeSesionService {
  private readonly logger = new Logger(IdentidadDeSesionService.name);

  constructor(private readonly users: UsersService) {}

  async resolver(
    token: Pick<TokenDecodificado, 'uid' | 'email' | 'emailVerified'>,
    perfil: PerfilDeSesion,
  ): Promise<User | null> {
    if (!token.uid) return null;

    const porUid = await this.users.findParaSesion(
      { firebaseUid: token.uid },
      perfil,
    );
    if (porUid) return porUid;

    if (!token.email || token.emailVerified !== true) return null;

    const porEmail = await this.users.findParaSesion(
      { email: token.email },
      perfil,
    );
    if (!porEmail) return null;

    // Otro pedido del mismo ingreso lo vinculó entre la búsqueda por uid y la
    // del correo: el uid guardado es el de este token, así que entra.
    if (porEmail.firebaseUid === token.uid) return porEmail;

    if (porEmail.firebaseUid) {
      this.logger.warn(
        `El usuario ${porEmail.userId} ya tiene otro uid de Firebase: el token ${token.uid} no entra por correo`,
      );
      return null;
    }

    const vinculado = await this.users.vincularFirebaseUid(
      porEmail.userId,
      token.uid,
    );
    if (!vinculado) {
      // Otro pedido del mismo ingreso (el socket y la primera llamada HTTP van
      // juntos) pudo vincularlo recién: si el uid ya es de este usuario, entra.
      const yaVinculado = await this.users.findParaSesion(
        { firebaseUid: token.uid },
        perfil,
      );
      return yaVinculado?.userId === porEmail.userId ? yaVinculado : null;
    }

    this.logger.log(
      `Usuario ${porEmail.userId} vinculado a su uid de Firebase por correo verificado`,
    );
    porEmail.firebaseUid = token.uid;
    return porEmail;
  }
}
