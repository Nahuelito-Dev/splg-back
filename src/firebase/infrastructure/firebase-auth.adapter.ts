import { Inject, Injectable, Optional } from '@nestjs/common';
import { app, auth } from 'firebase-admin';
import { IntegracionObservada } from '../../observability/integraciones/integracion-observada';
import { observarSiHay } from '../../observability/integraciones/observar';
import { FIREBASE_ADMIN_APP } from '../firebase.constants';
import { FirebaseAuthPort } from '../ports/firebase-auth.port';
import { clasificarErrorDeFirebaseAuth } from './clasificar-firebase';

/**
 * Adapter del FirebaseAuthPort sobre el Admin SDK, usando la ÚNICA app admin
 * inicializada por `FirebaseModule` (inyectada por token, no reinicializada
 * acá). Único lugar del dominio que conoce `firebase-admin` para auth.
 *
 * Cada llamada se observa como `firebase_auth` (DISENO-OBSERVABILIDAD §7.3): un
 * token de usuario vencido o inválido, un correo repetido o un usuario que no
 * existe no son fallas de la integración.
 */
@Injectable()
export class FirebaseAuthAdapter extends FirebaseAuthPort {
  constructor(
    @Inject(FIREBASE_ADMIN_APP) private readonly adminApp: app.App,
    @Optional() private readonly observada?: IntegracionObservada,
  ) {
    super();
  }

  private observar<T>(operacion: string, fn: () => Promise<T>): Promise<T> {
    return observarSiHay(this.observada, 'firebase_auth', operacion, null, fn, {
      clasificarError: clasificarErrorDeFirebaseAuth,
    });
  }

  verifyIdToken(token: string): Promise<auth.DecodedIdToken> {
    return this.observar('verify_token', () =>
      this.adminApp.auth().verifyIdToken(token),
    );
  }

  createUser(props: auth.CreateRequest): Promise<auth.UserRecord> {
    return this.observar('user_create', () =>
      this.adminApp.auth().createUser(props),
    );
  }

  getUserByEmail(email: string): Promise<auth.UserRecord> {
    return this.observar('user_get', () =>
      this.adminApp.auth().getUserByEmail(email),
    );
  }

  deleteUser(uid: string): Promise<void> {
    return this.observar('user_delete', () =>
      this.adminApp.auth().deleteUser(uid),
    );
  }

  updateUser(uid: string, props: auth.UpdateRequest): Promise<auth.UserRecord> {
    return this.observar('user_update', () =>
      this.adminApp.auth().updateUser(uid, props),
    );
  }

  revokeRefreshTokens(uid: string): Promise<void> {
    return this.observar('revoke_tokens', () =>
      this.adminApp.auth().revokeRefreshTokens(uid),
    );
  }

  generatePasswordResetLink(
    email: string,
    actionCodeSettings?: auth.ActionCodeSettings,
  ): Promise<string> {
    return this.observar('link_generate', () =>
      this.adminApp.auth().generatePasswordResetLink(email, actionCodeSettings),
    );
  }

  generateEmailVerificationLink(
    email: string,
    actionCodeSettings?: auth.ActionCodeSettings,
  ): Promise<string> {
    return this.observar('link_generate', () =>
      this.adminApp
        .auth()
        .generateEmailVerificationLink(email, actionCodeSettings),
    );
  }
}
