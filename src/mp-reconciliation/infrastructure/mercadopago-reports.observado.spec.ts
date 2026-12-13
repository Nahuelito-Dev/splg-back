import { ConfigService } from '@nestjs/config';
import { MercadoPagoCredentialsService } from '../../distributor/mercadopago-credentials.service';
import { crearObservadaDePrueba } from '../../observability/integraciones/testing/observada-de-prueba';
import {
  MpReportsError,
  type MpReportsErrorKind,
} from '../domain/mp-reports.port';
import {
  clasificarErrorDeLosReportes,
  MercadoPagoReportsAdapter,
} from './mercadopago-reports.adapter';

const A = '11111111-1111-4111-8111-111111111111';

describe('clasificarErrorDeLosReportes', () => {
  it.each<[MpReportsErrorKind, string]>([
    ['unauthorized', 'rejected'],
    ['timeout', 'timeout'],
    ['rejected', 'business'],
    ['unavailable', 'error'],
    ['rate_limited', 'error'],
    ['invalid_response', 'error'],
  ])('%s → %s', (kind, esperado) => {
    expect(clasificarErrorDeLosReportes(new MpReportsError(kind, 'x'))).toBe(
      esperado,
    );
  });
  it('un error que no es de los reportes es una falla', () => {
    expect(clasificarErrorDeLosReportes(new Error('x'))).toBe('error');
  });
});

describe('MercadoPagoReportsAdapter observado', () => {
  let fetchMock: jest.SpyInstance;
  const resolve = jest.fn();

  const armar = () => {
    const t = crearObservadaDePrueba();
    const adapter = new MercadoPagoReportsAdapter(
      { get: () => 'token' } as unknown as ConfigService,
      { resolve } as unknown as MercadoPagoCredentialsService,
      t.obs,
    );
    return { t, adapter };
  };

  beforeEach(() => {
    resolve.mockReset().mockResolvedValue({
      accessToken: 'token-propio',
      source: 'own',
      distributorId: A,
    });
    fetchMock = jest.spyOn(global, 'fetch');
  });
  afterEach(() => fetchMock.mockRestore());

  it('un 401 se cuenta como credencial rechazada de la empresa dueña de la cuenta', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 401 }));
    const { t, adapter } = armar();
    await expect(adapter.listReports(A)).rejects.toBeInstanceOf(MpReportsError);
    expect(await t.llamadas()).toEqual([
      expect.objectContaining({
        operation: 'report_list',
        distributorKey: A,
        rejected: 1,
      }),
    ]);
  });

  it('un 400 no es falla y cada operación cae en la suya', async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 400 }));
    const { t, adapter } = armar();
    await expect(
      adapter.requestReport({
        from: new Date(),
        to: new Date(),
        distributorId: A,
      }),
    ).rejects.toBeInstanceOf(MpReportsError);
    fetchMock.mockResolvedValueOnce(new Response('a,b', { status: 200 }));
    await adapter.downloadReport('r.csv', A);
    const filas = await t.llamadas();
    expect(filas.map((f) => f.operation).sort()).toEqual([
      'report_download',
      'report_request',
    ]);
    expect(filas.every((f) => f.errors === 0 && f.rejected === 0)).toBe(true);
  });

  it('una falla de red y un 500 se cuentan como error; un plazo vencido, como timeout', async () => {
    const { t, adapter } = armar();
    fetchMock.mockResolvedValueOnce(new Response('', { status: 503 }));
    await adapter.listReports(A).catch(() => undefined);
    fetchMock.mockRejectedValueOnce(
      Object.assign(new Error('t'), { name: 'TimeoutError' }),
    );
    await adapter.listReports(A).catch(() => undefined);
    expect(await t.llamadas()).toEqual([
      expect.objectContaining({ calls: 2, errors: 1, timeouts: 1 }),
    ]);
  });

  it('sin token no se llama a nadie: no cuenta', async () => {
    resolve.mockResolvedValue({
      accessToken: '',
      source: 'system',
      distributorId: null,
    });
    const { t, adapter } = armar();
    await expect(adapter.listReports(A)).rejects.toMatchObject({
      kind: 'not_configured',
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await t.llamadas()).toEqual([]);
  });
});
