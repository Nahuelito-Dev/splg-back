import type { ExecutionContext } from '@nestjs/common';
import { firmarIngesta } from '../../lead/domain/firma-de-ingesta';
import { esAltaDeLeadFirmada } from './app-throttler.guard';

const SECRETO = 'secreto-de-prueba-de-16-o-mas';
const IP = '203.0.113.9';
const CUERPO = Buffer.from('{"contactName":"Laura"}');

const contexto = (
  req: Record<string, unknown>,
  tipo = 'http',
): ExecutionContext =>
  ({
    getType: () => tipo,
    switchToHttp: () => ({ getRequest: () => req }),
  }) as unknown as ExecutionContext;

function pedidoFirmado(cambios: Record<string, unknown> = {}) {
  const marca = String(Math.floor(Date.now() / 1000));
  return {
    method: 'POST',
    path: '/api/v3/public/leads',
    rawBody: CUERPO,
    headers: {
      'x-lead-timestamp': marca,
      'x-lead-client-ip': IP,
      'x-lead-signature': `sha256=${firmarIngesta(SECRETO, marca, IP, CUERPO)}`,
    },
    ...cambios,
  };
}

describe('esAltaDeLeadFirmada', () => {
  const previo = process.env.LEADS_INGEST_SECRET;
  beforeEach(() => {
    process.env.LEADS_INGEST_SECRET = SECRETO;
  });
  afterAll(() => {
    if (previo === undefined) delete process.env.LEADS_INGEST_SECRET;
    else process.env.LEADS_INGEST_SECRET = previo;
  });

  it('cuenta el alta con firma válida', () => {
    expect(esAltaDeLeadFirmada(contexto(pedidoFirmado()))).toBe(true);
  });

  it('no cuenta lo que no está firmado, así la basura no agota el cupo global', () => {
    expect(esAltaDeLeadFirmada(contexto(pedidoFirmado({ headers: {} })))).toBe(
      false,
    );
    expect(
      esAltaDeLeadFirmada(
        contexto(
          pedidoFirmado({
            headers: {
              'x-lead-timestamp': String(Math.floor(Date.now() / 1000)),
              'x-lead-signature': `sha256=${'a'.repeat(64)}`,
            },
          }),
        ),
      ),
    ).toBe(false);
  });

  it('no cuenta si la IP informada no es la que se firmó: no se puede agotar el cupo de otra IP', () => {
    const pedido = pedidoFirmado();
    expect(
      esAltaDeLeadFirmada(
        contexto({
          ...pedido,
          headers: { ...pedido.headers, 'x-lead-client-ip': '198.51.100.7' },
        }),
      ),
    ).toBe(false);
  });

  it('no cuenta si se saca la IP firmada para caer en otro cupo', () => {
    const pedido = pedidoFirmado();
    const sinIp = { ...pedido.headers } as Record<string, string>;
    delete sinIp['x-lead-client-ip'];
    expect(esAltaDeLeadFirmada(contexto({ ...pedido, headers: sinIp }))).toBe(
      false,
    );
  });

  it('no cuenta si el cuerpo cambió después de firmar', () => {
    expect(
      esAltaDeLeadFirmada(
        contexto(pedidoFirmado({ rawBody: Buffer.from('{"otro":1}') })),
      ),
    ).toBe(false);
  });

  it('no cuenta otra ruta, otro método ni un contexto que no es HTTP', () => {
    expect(
      esAltaDeLeadFirmada(contexto(pedidoFirmado({ path: '/api/v3/orders' }))),
    ).toBe(false);
    expect(
      esAltaDeLeadFirmada(contexto(pedidoFirmado({ method: 'GET' }))),
    ).toBe(false);
    expect(esAltaDeLeadFirmada(contexto(pedidoFirmado(), 'ws'))).toBe(false);
  });

  it('sin secreto configurado no cuenta nada', () => {
    delete process.env.LEADS_INGEST_SECRET;
    expect(esAltaDeLeadFirmada(contexto(pedidoFirmado()))).toBe(false);
  });
});
