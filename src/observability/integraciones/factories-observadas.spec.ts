import type { FactoryProvider, Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DocumentReaderModule } from '../../document-reader/document-reader.module';
import { DocumentReaderPort } from '../../document-reader/document-reader.port';
import { MercadoPagoReportsPort } from '../../mp-reconciliation/domain/mp-reports.port';
import { MpReconciliationModule } from '../../mp-reconciliation/mp-reconciliation.module';
import { IntegracionObservada } from './integracion-observada';

/**
 * Los adaptadores reales que arma un factory tienen que recibir el medidor: sin él, sus llamadas no cuentan y la
 * integración figura sin uso aunque esté caída.
 */
const factoryDe = (modulo: object, token: unknown): FactoryProvider => {
  const providers = Reflect.getMetadata('providers', modulo) as Provider[];
  const provider = providers.find(
    (p): p is FactoryProvider =>
      typeof p === 'object' && 'provide' in p && p.provide === token,
  );
  if (!provider) throw new Error('no está el provider');
  return provider;
};

const medidorDe = (adaptador: unknown): unknown =>
  (adaptador as { observada?: unknown }).observada;

describe('factories de adaptadores observados', () => {
  const observada = {} as IntegracionObservada;

  it('el lector real recibe el medidor; el nulo (sin clave) no observa nada', () => {
    const f = factoryDe(DocumentReaderModule, DocumentReaderPort);
    expect(f.inject).toContainEqual({
      token: IntegracionObservada,
      optional: true,
    });
    const configuracion = { modelo: 'm', esfuerzo: 'medium' };
    expect(medidorDe(f.useFactory({}, configuracion, observada))).toBe(
      observada,
    );
    expect(
      medidorDe(f.useFactory(null, configuracion, observada)),
    ).toBeUndefined();
  });

  it('los reportes reales de Mercado Pago reciben el medidor; el falso no', () => {
    const f = factoryDe(MpReconciliationModule, MercadoPagoReportsPort);
    expect(f.inject).toContainEqual({
      token: IntegracionObservada,
      optional: true,
    });
    const config = (valores: Record<string, string>) =>
      ({ get: (clave: string) => valores[clave] }) as unknown as ConfigService;
    expect(medidorDe(f.useFactory(config({}), {}, observada))).toBe(observada);
    const falso: unknown = f.useFactory(
      config({ MP_REPORTS_DRIVER: 'fake', NODE_ENV: 'test' }),
      {},
      observada,
    );
    expect(medidorDe(falso)).toBeUndefined();
  });
});
