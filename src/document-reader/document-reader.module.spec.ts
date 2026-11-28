import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';

import { DocumentReadingService } from '../document-reading/document-reading.service';
import { ReceiptReaderModule } from '../receipt-reader/receipt-reader.module';
import { ReceiptReaderPort } from '../receipt-reader/receipt-reader.port';
import { ClaudeDocumentReader } from './claude-document-reader';
import {
  crearClienteDiferido,
  DocumentReaderModule,
} from './document-reader.module';
import { DocumentReaderPort } from './document-reader.port';
import { LectorDeDocumentosNulo } from './lector-de-documentos-nulo';

/** El servicio de lecturas necesita la base: acá alcanza con que exista. */
@Global()
@Module({
  providers: [{ provide: DocumentReadingService, useValue: {} }],
  exports: [DocumentReadingService],
})
class LecturasDePruebaModule {}

async function armar(env: Record<string, string>) {
  const modulo = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        load: [() => env],
      }),
      LecturasDePruebaModule,
      DocumentReaderModule,
      ReceiptReaderModule,
    ],
  }).compile();
  return {
    documentos: modulo.get(DocumentReaderPort),
    comprobantes: modulo.get(ReceiptReaderPort),
  };
}

describe('DocumentReaderModule', () => {
  it('no instancia el SDK hasta el primer create y conserva sus opciones', async () => {
    const create = jest.fn().mockResolvedValue({});
    let opciones: {
      apiKey?: string;
      timeout?: number;
      maxRetries?: number;
    } | null = null;
    class AnthropicDePrueba {
      readonly messages = { create };
      readonly beta = { messages: { create } };

      constructor(opcionesDelCliente: {
        apiKey?: string;
        timeout?: number;
        maxRetries?: number;
      }) {
        opciones = opcionesDelCliente;
      }
    }

    const cliente = crearClienteDiferido(
      'clave-de-prueba',
      () => AnthropicDePrueba as never,
    );
    expect(opciones).toBeNull();

    await cliente.messages.create({
      model: 'claude-haiku-5-5',
      max_tokens: 1,
      messages: [],
    });

    expect(opciones).toEqual({
      apiKey: 'clave-de-prueba',
      timeout: 60_000,
      maxRetries: 1,
    });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('con ANTHROPIC_API_KEY lee con Claude, y el escaneo de comprobantes queda disponible', async () => {
    const { documentos, comprobantes } = await armar({
      ANTHROPIC_API_KEY: 'sk-ant-api03-de-prueba',
    });
    expect(documentos).toBeInstanceOf(ClaudeDocumentReader);
    expect(documentos.disponible).toBe(true);
    expect(comprobantes.disponible).toBe(true);
  });

  it('sin la clave usa el lector nulo: nada se lee y se carga a mano', async () => {
    const { documentos, comprobantes } = await armar({});
    expect(documentos).toBeInstanceOf(LectorDeDocumentosNulo);
    expect(comprobantes.disponible).toBe(false);
    await expect(
      documentos.leer({
        buffer: Buffer.from('x'),
        mimeType: 'application/pdf',
      }),
    ).resolves.toBeNull();
  });

  it('el cliente diferido es un objeto común: Nest puede leer metadatos de su constructor al arrancar', () => {
    const cliente = crearClienteDiferido('clave-de-prueba', () => {
      throw new Error('no se tiene que cargar el SDK');
    });
    expect(cliente.constructor).toBe(Object);
    expect(() => {
      Reflect.getMetadata('graphql:resolver_type', cliente.constructor);
    }).not.toThrow();
    expect(typeof cliente.messages.create).toBe('function');
    expect(typeof cliente.beta.messages.create).toBe('function');
  });
});
