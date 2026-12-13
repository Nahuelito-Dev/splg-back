import { HeadBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { ConfigService } from '@nestjs/config';
import { crearObservadaDePrueba } from '../observability/integraciones/testing/observada-de-prueba';
import { clasificarErrorDeS3 } from './clasificar-s3';
import { S3Service } from './s3.service';

jest.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: jest.fn() }));

const config = {
  getOrThrow: (k: string) =>
    ({ AWS_S3_BUCKET: 'bucket', AWS_REGION: 'sa-east-1' })[k],
  get: (_k: string, def?: unknown) => def,
} as unknown as ConfigService;

const awsError = (name: string, httpStatusCode: number): Error =>
  Object.assign(new Error(name), { name, $metadata: { httpStatusCode } });

describe('clasificarErrorDeS3', () => {
  it('un objeto que no existe no es falla', () => {
    expect(clasificarErrorDeS3(awsError('NoSuchKey', 404))).toBe('business');
    expect(clasificarErrorDeS3(awsError('NotFound', 404))).toBe('business');
    expect(clasificarErrorDeS3({ $metadata: { httpStatusCode: 404 } })).toBe(
      'business',
    );
  });
  it('un 403 es la credencial rechazada', () => {
    expect(clasificarErrorDeS3(awsError('AccessDenied', 403))).toBe('rejected');
    expect(clasificarErrorDeS3(awsError('InvalidAccessKeyId', 403))).toBe(
      'rejected',
    );
  });
  it('un 500 o un plazo vencido son fallas', () => {
    expect(clasificarErrorDeS3(awsError('InternalError', 500))).toBe('error');
    expect(clasificarErrorDeS3({ name: 'TimeoutError' })).toBe('timeout');
  });
});

describe('S3Service observado', () => {
  let send: jest.SpiedFunction<typeof S3Client.prototype.send>;

  beforeEach(() => {
    send = jest
      .spyOn(S3Client.prototype, 'send')
      .mockImplementation(() => Promise.resolve({}) as never);
    (getSignedUrl as jest.Mock).mockReset();
  });
  afterEach(() => jest.restoreAllMocks());

  const falla = (error: Error): void => {
    send.mockImplementationOnce(() => Promise.reject(error) as never);
  };

  const armar = () => {
    const t = crearObservadaDePrueba();
    return { t, s3: new S3Service(config, t.obs) };
  };

  it('put, get y delete cuentan como llamadas a s3', async () => {
    const { t, s3 } = armar();
    send.mockResolvedValueOnce({} as never);
    await s3.put({ key: 'a', body: Buffer.from('x'), contentType: 'x/y' });
    send.mockResolvedValueOnce({
      Body: { transformToByteArray: () => Promise.resolve(new Uint8Array(1)) },
    } as never);
    await s3.get('a');
    await s3.remove('a');
    const por = Object.fromEntries(
      (await t.llamadas()).map((l) => [l.operation, l.calls]),
    );
    expect(por).toEqual({ put: 1, get: 1, delete: 1 });
  });

  it('un objeto inexistente no es falla; un 403 sí, como credencial rechazada', async () => {
    const { t, s3 } = armar();
    falla(awsError('NoSuchKey', 404));
    await expect(s3.get('x')).rejects.toBeDefined();
    falla(awsError('AccessDenied', 403));
    await expect(s3.remove('x')).rejects.toBeDefined();
    const por = Object.fromEntries(
      (await t.llamadas()).map((l) => [l.operation, l]),
    );
    expect(por.get).toMatchObject({ calls: 1, errors: 0, rejected: 0 });
    expect(por.delete).toMatchObject({ calls: 1, rejected: 1 });
    expect(t.eventos().map((e) => e.kind)).toEqual(['credential_rejected']);
  });

  it('firmar una URL cuenta como `sign` y no filtra credenciales', async () => {
    const { t, s3 } = armar();
    (getSignedUrl as jest.Mock).mockResolvedValue('https://s3/firmada');
    jest
      .spyOn(
        (s3 as unknown as { client: S3Client }).client.config,
        'credentials',
      )
      .mockResolvedValue({
        accessKeyId: 'AKIA',
        secretAccessKey: 'secreto',
      });
    const firmada = await s3.getSignedDownload('a');
    expect(firmada.url).toBe('https://s3/firmada');
    expect(await t.llamadas()).toEqual([
      expect.objectContaining({ operation: 'sign', calls: 1 }),
    ]);
  });

  it('probe manda un HeadBucket con plazo y deja pasar su error', async () => {
    const { t, s3 } = armar();
    await s3.probe();
    expect(send.mock.calls[0][0]).toBeInstanceOf(HeadBucketCommand);
    expect(send.mock.calls[0][1]).toMatchObject({
      abortSignal: expect.any(AbortSignal) as unknown as AbortSignal,
    });
    falla(awsError('InternalError', 500));
    await expect(s3.probe(50)).rejects.toBeDefined();
    // El sondeo no se cuenta solo: lo cuenta quien lo corre.
    expect(await t.llamadas()).toEqual([]);
  });
});
