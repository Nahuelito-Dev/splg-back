import { auditContext } from '../audit/data/audit-context';
import { soporteSinAlcance, soporteTerminado } from '../common/errors/soporte';
import {
  contentDisposition,
  Disposicion,
  disposicionSegura,
} from './content-disposition';
import {
  Injectable,
  InternalServerErrorException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { IntegracionObservada } from '../observability/integraciones/integracion-observada';
import { observarSiHay } from '../observability/integraciones/observar';
import { clasificarErrorDeS3 } from './clasificar-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { readS3Settings } from './s3.config';

/** Lo que hace falta para guardar un archivo. */
export interface S3ObjectInput {
  /** Clave única dentro del bucket (incluye "carpeta": p. ej. `fleet/2026/09/uuid.pdf`). */
  key: string;
  body: Buffer;
  contentType: string;
}

/** URL de descarga directa desde S3, con su vencimiento. */
export interface SignedDownload {
  url: string;
  expiresAt: Date;
}

/**
 * Cliente de Amazon S3 (o de un S3 compatible, como MinIO en desarrollo): el
 * único proveedor de archivos de la app.
 *
 * - Credenciales: si vienen `AWS_ACCESS_KEY_ID` y `AWS_SECRET_ACCESS_KEY` se
 *   usan; si no, el SDK resuelve la cadena por defecto de AWS (rol IAM del
 *   servidor, perfil).
 * - `AWS_S3_ENDPOINT` + `AWS_S3_FORCE_PATH_STYLE=true` apuntan a MinIO.
 * - Los objetos se guardan cifrados en reposo (SSE-S3, `AES256`) y el bucket
 *   es privado: la descarga NO pasa por este backend, `getSignedDownload`
 *   devuelve una URL firmada de corta duración.
 */
@Injectable()
export class S3Service {
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly signedUrlTtlSeconds: number;

  constructor(
    config: ConfigService,
    @Optional() private readonly observada?: IntegracionObservada,
  ) {
    const settings = readS3Settings(config);
    this.bucket = settings.bucket;
    this.signedUrlTtlSeconds = settings.signedUrlTtlSeconds;
    this.client = new S3Client(settings.client);
  }

  /** Cada llamada a S3 se observa como `s3` (§7.3); un objeto inexistente no es una falla. */
  private observar<T>(operacion: string, fn: () => Promise<T>): Promise<T> {
    return observarSiHay(this.observada, 's3', operacion, null, fn, {
      clasificarError: clasificarErrorDeS3,
    });
  }

  async put({ key, body, contentType }: S3ObjectInput): Promise<void> {
    await this.observar('put', () =>
      this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          ServerSideEncryption: 'AES256',
        }),
      ),
    );
  }

  /** Contenido de un objeto del bucket (sólo para archivos chicos que el back arma: logos, sellos). */
  async get(key: string): Promise<Buffer> {
    const { Body } = await this.observar('get', () =>
      this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key })),
    );
    if (!Body)
      throw new InternalServerErrorException(
        'El objeto pedido no tiene contenido',
      );
    return Buffer.from(await Body.transformToByteArray());
  }

  async remove(key: string): Promise<void> {
    await this.observar('delete', () =>
      this.client.send(
        new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
      ),
    );
  }

  /**
   * Sondeo liviano (D-O6): `HeadBucket` con plazo corto. Lanza si el bucket no
   * responde; quien lo corre decide cómo contarlo.
   */
  async probe(plazoMs = 5000): Promise<void> {
    await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }), {
      abortSignal: AbortSignal.timeout(plazoMs),
    });
  }

  async getSignedDownload(
    key: string,
    options?: {
      fileName?: string;
      /** `inline` sólo se respeta si `contentType` es de los que se muestran sin riesgo. */
      disposition?: Disposicion;
      /** Tipo guardado del archivo; con `inline` seguro se fuerza en la respuesta. */
      contentType?: string;
    },
  ): Promise<SignedDownload> {
    const disposicion = disposicionSegura(
      options?.disposition,
      options?.contentType,
    );
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ...(options?.fileName
        ? {
            ResponseContentDisposition: contentDisposition(
              options.fileName,
              disposicion,
            ),
          }
        : {}),
      ...(disposicion === 'inline' && options?.contentType
        ? { ResponseContentType: options.contentType.split(';')[0].trim() }
        : {}),
    });
    const expiresIn = segundosDeLaFirma(this.signedUrlTtlSeconds);
    let expiresAt = new Date(Date.now() + expiresIn * 1000);
    // Con credenciales temporales (rol IAM) la URL deja de servir cuando vence
    // la sesión, aunque el TTL sea mayor: `expiresAt` toma el menor de los dos.
    const { expiration, url } = await this.observar('sign', async () => {
      const credenciales = await this.client.config.credentials();
      return {
        expiration: credenciales.expiration,
        url: await getSignedUrl(this.client, command, { expiresIn }),
      };
    });
    if (expiration && expiration < expiresAt) expiresAt = expiration;
    const soporte = auditContext.getStore()?.soporte;
    if (soporte) soporte.archivos = (soporte.archivos ?? 0) + 1;
    return { url, expiresAt };
  }
}

/**
 * Tope de una URL firmada en modo soporte. S3 no revoca una firma ya emitida:
 * si la sesión se revoca o termina, la URL sigue sirviendo hasta vencer. Con
 * 60 s esa ventana queda acotada (riesgo aceptado, MODO-SOPORTE.md §9).
 */
export const FIRMA_MAXIMA_EN_SOPORTE_SEGUNDOS = 60;

/**
 * Cuánto dura una URL firmada. En modo soporte (§4.7): sin el alcance `files`
 * no se firma nada (403 `SUPPORT_SCOPE_REQUIRED`; quien firma una foto para un
 * listado lo atrapa y deja `null`), y con él dura lo menor entre el TTL, 60 s
 * y lo que le queda a la sesión.
 */
export function segundosDeLaFirma(
  ttlSegundos: number,
  ahora: Date = new Date(),
): number {
  const soporte = auditContext.getStore()?.soporte;
  if (!soporte) return ttlSegundos;
  if (!soporte.alcance.includes('files')) throw soporteSinAlcance('files');
  const restante = Math.floor(
    (soporte.vence.getTime() - ahora.getTime()) / 1000,
  );
  if (restante < 1) throw soporteTerminado();
  return Math.min(ttlSegundos, FIRMA_MAXIMA_EN_SOPORTE_SEGUNDOS, restante);
}
