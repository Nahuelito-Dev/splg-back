import Anthropic from '@anthropic-ai/sdk';
import { ConsultaAlAsistente } from '../assistant-ai/consulta-al-modelo';
import { crearObservadaDePrueba } from '../observability/integraciones/testing/observada-de-prueba';
import {
  ClaudeDocumentReader,
  ClienteAnthropic,
} from './claude-document-reader';
import { TipoDeDocumento } from './tipos-de-documento';

const A = '11111111-1111-4111-8111-111111111111';
const ARCHIVO = { buffer: Buffer.from('pdf'), mimeType: 'application/pdf' };
const LECTURA = {
  content: [
    {
      type: 'text' as const,
      text: JSON.stringify({
        tipo: TipoDeDocumento.OTRO,
        legible: true,
        campos: [],
        avisos: [],
      }),
    },
  ],
  stop_reason: 'end_turn',
  model: 'claude-opus-5-5',
  usage: { input_tokens: 10, output_tokens: 5 },
};

describe('ClaudeDocumentReader observado', () => {
  const armar = (create: jest.Mock) => {
    const t = crearObservadaDePrueba();
    const lector = new ClaudeDocumentReader(
      { beta: { messages: { create } } } as unknown as ClienteAnthropic,
      { modelo: 'claude-opus-5-5', esfuerzo: 'medium' },
      t.obs,
    );
    return { t, lector };
  };

  it('una lectura correcta cuenta como llamada de la empresa que la pidió', async () => {
    const { t, lector } = armar(jest.fn().mockResolvedValue(LECTURA));
    await lector.leer(ARCHIVO, { distributorId: A });
    expect(await t.llamadas()).toEqual([
      expect.objectContaining({
        integration: 'document_reader',
        operation: 'read',
        distributorKey: A,
        calls: 1,
        errors: 0,
      }),
    ]);
  });

  it('una falla del proveedor se cuenta, sigue devolviendo null y no filtra la clave', async () => {
    const create = jest.fn().mockRejectedValue(
      new Anthropic.APIError(
        500,
        {
          error: {
            message:
              'boom x-api-key: sk-ant-secreto-123456789012345678901234567890',
          },
        },
        'boom',
        new Headers(),
      ),
    );
    const { t, lector } = armar(create);
    await expect(
      lector.leer(ARCHIVO, { distributorId: A }),
    ).resolves.toBeNull();
    expect(await t.llamadas()).toEqual([
      expect.objectContaining({ calls: 1, errors: 1, distributorKey: A }),
    ]);
    expect(JSON.stringify(t.eventos())).not.toContain('sk-ant-secreto');
  });

  it('la clave rechazada (401) es una credencial rechazada', async () => {
    const create = jest
      .fn()
      .mockRejectedValue(
        new Anthropic.APIError(
          401,
          { error: { message: 'invalid x-api-key' } },
          'x',
          new Headers(),
        ),
      );
    const { t, lector } = armar(create);
    await lector.leer(ARCHIVO);
    expect(await t.llamadas()).toEqual([
      expect.objectContaining({
        rejected: 1,
        distributorKey: expect.stringMatching(/^0{8}/) as unknown as string,
      }),
    ]);
  });

  it('un plazo vencido de la API cuenta como timeout', async () => {
    const create = jest
      .fn()
      .mockRejectedValue(new Anthropic.APIConnectionTimeoutError());
    const { t, lector } = armar(create);
    await lector.leer(ARCHIVO);
    expect(await t.llamadas()).toEqual([
      expect.objectContaining({ calls: 1, timeouts: 1, errors: 0 }),
    ]);
  });

  it('un archivo vacío no llama a nadie', async () => {
    const create = jest.fn();
    const { t, lector } = armar(create);
    await lector.leer({ buffer: Buffer.alloc(0), mimeType: 'application/pdf' });
    expect(create).not.toHaveBeenCalled();
    expect(await t.llamadas()).toEqual([]);
  });
});

describe('ConsultaAlAsistente observado', () => {
  const consulta = {
    system: [],
    mensajes: [{ role: 'user' as const, content: 'hola' }],
    herramientas: [],
    ejecutar: jest.fn(),
  };

  it('cada vuelta al modelo es una llamada `assistant_query` de document_reader', async () => {
    const t = crearObservadaDePrueba();
    const create = jest
      .fn()
      .mockRejectedValue(
        new Anthropic.APIError(529, {}, 'sobrecargado', new Headers()),
      );
    const servicio = new ConsultaAlAsistente({ messages: { create } }, t.obs);
    const r = await servicio.consultar(consulta);
    expect(r.tipo).toBe('derivar');
    expect(await t.llamadas()).toEqual([
      expect.objectContaining({
        integration: 'document_reader',
        operation: 'assistant_query',
        calls: 1,
        errors: 1,
      }),
    ]);
  });

  it('sin cliente no cuenta nada', async () => {
    const t = crearObservadaDePrueba();
    await new ConsultaAlAsistente(null, t.obs).consultar(consulta);
    expect(await t.llamadas()).toEqual([]);
  });
});
