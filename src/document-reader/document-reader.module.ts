import type Anthropic from '@anthropic-ai/sdk';
import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { crearCargadorPerezoso } from '../carga-diferida';
import { IntegracionObservada } from '../observability/integraciones/integracion-observada';

import {
  CLIENTE_ANTHROPIC,
  CONFIGURACION_DEL_LECTOR,
  ClaudeDocumentReader,
  ConfiguracionDelLector,
  ClienteAnthropic,
} from './claude-document-reader';
import { DocumentReaderPort } from './document-reader.port';
import { LectorDeDocumentosNulo } from './lector-de-documentos-nulo';

/** Modelo por omisión del lector; `LECTOR_MODELO` lo cambia sin tocar el código. */
export const MODELO_DEL_LECTOR = 'claude-opus-5-5';

const cargarAnthropic =
  crearCargadorPerezoso<typeof import('@anthropic-ai/sdk')>(
    '@anthropic-ai/sdk',
  );
type ConstructorDeAnthropic = new (
  opciones: ConstructorParameters<typeof Anthropic>[0],
) => Anthropic;

export function crearClienteDiferido(
  apiKey: string,
  cargarConstructor: () => ConstructorDeAnthropic = () =>
    cargarAnthropic().default,
): ClienteAnthropic {
  let cliente: Promise<Anthropic> | null = null;
  const cargarCliente = async (): Promise<Anthropic> => {
    cliente ??= Promise.resolve(
      new (cargarConstructor())({
        apiKey,
        timeout: 60_000,
        maxRetries: 1,
      }),
    );
    return await cliente;
  };
  // Objeto común (no un Proxy): Nest recorre los proveedores y lee metadatos de
  // su `constructor`; un Proxy que devuelve undefined para todo lo rompe al arrancar.
  return {
    messages: {
      create: (...argumentos: Parameters<Anthropic['messages']['create']>) =>
        cargarCliente().then((clienteCargado) =>
          clienteCargado.messages.create(...argumentos),
        ),
    },
    beta: {
      messages: {
        create: (
          ...argumentos: Parameters<Anthropic['beta']['messages']['create']>
        ) =>
          cargarCliente().then((clienteCargado) =>
            clienteCargado.beta.messages.create(...argumentos),
          ),
      },
    },
  } as ClienteAnthropic;
}

/**
 * Lector de documentos del módulo M6. Con `ANTHROPIC_API_KEY` lee con Claude;
 * sin ella, el lector nulo y los datos se cargan a mano.
 */
@Global()
@Module({
  providers: [
    {
      provide: CLIENTE_ANTHROPIC,
      inject: [ConfigService],
      useFactory: (config: ConfigService): ClienteAnthropic | null => {
        const apiKey = config.get<string>('ANTHROPIC_API_KEY');
        return apiKey ? crearClienteDiferido(apiKey) : null;
      },
    },
    {
      provide: CONFIGURACION_DEL_LECTOR,
      inject: [ConfigService],
      useFactory: (config: ConfigService): ConfiguracionDelLector => ({
        modelo: config.get<string>('LECTOR_MODELO') || MODELO_DEL_LECTOR,
        esfuerzo:
          (config.get<string>(
            'LECTOR_ESFUERZO',
          ) as ConfiguracionDelLector['esfuerzo']) || 'medium',
      }),
    },
    {
      provide: DocumentReaderPort,
      inject: [
        CLIENTE_ANTHROPIC,
        CONFIGURACION_DEL_LECTOR,
        { token: IntegracionObservada, optional: true },
      ],
      useFactory: (
        cliente: ClienteAnthropic | null,
        configuracion: ConfiguracionDelLector,
        observada?: IntegracionObservada,
      ): DocumentReaderPort =>
        // El lector nulo (sin clave) no llama a nadie: no se observa.
        cliente
          ? new ClaudeDocumentReader(cliente, configuracion, observada)
          : new LectorDeDocumentosNulo(),
    },
  ],
  // El cliente también lo usa el asistente con IA (B3), con su propio timeout por consulta.
  exports: [DocumentReaderPort, CLIENTE_ANTHROPIC],
})
export class DocumentReaderModule {}
