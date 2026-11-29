import { STATUS_CODES } from 'http';
import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EntityManager } from 'typeorm';
import { CODIGOS_DE_ERROR, conCodigo } from '../../common/errors/con-codigo';
import {
  ConfiguracionDeConsentimiento,
  leerConfiguracionDeConsentimiento,
} from '../../common/config/consentimiento.config';
import {
  TipoDeDocumentoLegal,
  UserConsent,
} from '../entities/user-consent.entity';

/** Lo que el cliente declaró al registrarse, tal como llegó. */
export interface PedidoDeConsentimiento {
  acceptedTerms?: boolean;
  termsVersion?: string;
  acceptedPrivacy?: boolean;
  privacyVersion?: string;
}

/** Desde dónde se aceptó. */
export interface OrigenDelConsentimiento {
  ip: string | null;
  userAgent: string | null;
}

/** Un documento que quedó aceptado, ya validado contra la versión vigente. */
export interface DocumentoAceptado {
  tipo: TipoDeDocumentoLegal;
  version: string;
}

const LARGO_UA = 255;

/**
 * El consentimiento a los términos y a la privacidad (Ley 25.326). Decide qué
 * documentos quedan aceptados (`resolver`, sin tocar la base: corre antes de
 * crear la cuenta en Firebase) y los guarda dentro de la transacción del alta
 * (`registrar`).
 */
@Injectable()
export class ConsentimientoService {
  constructor(private readonly config: ConfigService) {}

  /** Las versiones vigentes de los documentos legales. */
  vigentes(): ConfiguracionDeConsentimiento {
    return (
      this.config.get<ConfiguracionDeConsentimiento>('consentimiento') ??
      leerConfiguracionDeConsentimiento({})
    );
  }

  /**
   * Con `exigido` (API v3) tienen que venir los dos documentos aceptados. Sin
   * él, lo que no viene se omite, pero lo que viene tiene que ser válido.
   * Aceptar una versión que no es la vigente es un 409: la versión que
   * leyó el usuario ya no es la que rige y tiene que volver a leer.
   */
  resolver(
    pedido: PedidoDeConsentimiento,
    exigido: boolean,
  ): DocumentoAceptado[] {
    const vigentes = this.vigentes();
    const aceptados: DocumentoAceptado[] = [];

    const documentos = [
      {
        tipo: TipoDeDocumentoLegal.TERMS,
        acepta: pedido.acceptedTerms,
        version: pedido.termsVersion,
        vigente: vigentes.termsVersion,
        sinAceptar: CODIGOS_DE_ERROR.TERMS_NOT_ACCEPTED,
        desactualizada: CODIGOS_DE_ERROR.TERMS_VERSION_OUTDATED,
        nombre: 'los términos y condiciones',
      },
      {
        tipo: TipoDeDocumentoLegal.PRIVACY,
        acepta: pedido.acceptedPrivacy,
        version: pedido.privacyVersion,
        vigente: vigentes.privacyVersion,
        sinAceptar: CODIGOS_DE_ERROR.PRIVACY_NOT_ACCEPTED,
        desactualizada: CODIGOS_DE_ERROR.PRIVACY_VERSION_OUTDATED,
        nombre: 'la política de privacidad',
      },
    ];

    for (const d of documentos) {
      if (d.acepta !== true) {
        if (exigido || d.acepta === false) {
          throw conCodigo(
            BadRequestException,
            400,
            `Para registrarte tenés que aceptar ${d.nombre}`,
            d.sinAceptar,
          );
        }
        if (d.version !== undefined) {
          throw conCodigo(
            BadRequestException,
            400,
            `Indicaste la versión de ${d.nombre} pero no que la aceptás`,
            d.sinAceptar,
          );
        }
        continue;
      }
      if (d.version !== d.vigente) {
        // `conCodigo` no admite datos extra: el cuerpo se arma acá con el mismo
        // shape y `currentVersion` para que la app sepa qué mostrar.
        throw new ConflictException({
          statusCode: 409,
          message: `La versión de ${d.nombre} que aceptaste no es la vigente (${d.vigente}): volvé a leerla y aceptala de nuevo`,
          error: STATUS_CODES[409],
          code: d.desactualizada,
          currentVersion: d.vigente,
        });
      }
      aceptados.push({ tipo: d.tipo, version: d.version });
    }
    return aceptados;
  }

  /** Guarda los documentos aceptados, en la transacción del alta. */
  async registrar(
    manager: EntityManager,
    userId: string,
    aceptados: DocumentoAceptado[],
    origen: OrigenDelConsentimiento,
  ): Promise<void> {
    if (aceptados.length === 0) return;
    const repo = manager.getRepository(UserConsent);
    const ahora = new Date();
    await repo.save(
      aceptados.map((a) =>
        repo.create({
          userId,
          documentType: a.tipo,
          version: a.version,
          acceptedAt: ahora,
          ip: origen.ip,
          userAgent: origen.userAgent?.slice(0, LARGO_UA) ?? null,
        }),
      ),
    );
  }
}
