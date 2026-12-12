import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import mapaDeAuditoria from '../../audit/data/auditoria-mapa.datos.json';
import { normalizarClave, reglaDe } from './datos-sensibles';

/**
 * Que el registro no quede viejo: un campo nuevo con nombre de dato personal
 * tiene que tener una regla o figurar acá con el motivo.
 */
const PARECE_SENSIBLE =
  /phone|telefono|whatsapp|mail|correo|dni|cui[lt]|taxid|document|cbu|alias|holder|titular|street|calle|address|postalcode|domicilio|direccion|^lat$|^lng$|latitude|longitude|latl[an]|location|polyline|floor|apartment|instructions|birth|nacimiento|contact|receiver|destinatario|relationship|token|secret|password|^ip$/;

const EXCEPCIONES: Record<string, readonly string[]> = {
  'un id, un tipo, un estado, una fecha o una cantidad': [
    'addressId',
    'fromAddressId',
    'toAddressId',
    'locationId',
    'fromLocationId',
    'toLocationId',
    'originLocationId',
    'allocationId',
    'locationKind',
    'documentType',
    'documentKind',
    'documentStatus',
    'documentDate',
    'nextDocumentDueDate',
    'documentReading',
    'documentReadingUsdMonth',
    'documentReadings',
    'emailVerified',
    'phoneVerified',
    'emailedAt',
    'emailSent',
    'emailOutboxId',
    'tokensRevoked',
    'pushTokenUnlinked',
    'contacted',
    'bypassesDocuments',
    'openCircuits',
    'circuitOpenUntil',
  ],
  'un objeto o una lista: se recorre por dentro': [
    'addresses',
    'receiver',
    'documents',
    'emailOutbox',
    'fromLocation',
    'toLocation',
    'originLocation',
    'driverLocation',
    'tokens',
  ],
  'ya sale enmascarado para todos': [
    'recipientMasked',
    'accessTokenMasked',
    'webhookSecretMasked',
  ],
  'de la empresa o de la plataforma, no de una persona': [
    'supplierDocumentNumber',
    'supplierDocumentType',
    'supportEmail',
    'locationName',
    'locationLabel',
  ],
  'cupo o consumo de la IA': [
    'inputTokens',
    'outputTokens',
    'cacheCreationTokens',
    'cacheReadTokens',
    'assistantMonthlyTokenLimit',
    'assistantMonthlyTokenLimitPerCompany',
  ],
};

const RAIZ = join(__dirname, '../..');

function camposDelCodigo(): Set<string> {
  const campos = new Set<string>();
  const archivos = readdirSync(RAIZ, { recursive: true, encoding: 'utf8' });
  for (const archivo of archivos) {
    if (!/\.(dto|entity)\.ts$/.test(archivo)) continue;
    const texto = readFileSync(join(RAIZ, archivo), 'utf8');
    for (const [, campo] of texto.matchAll(
      /^ {2}(?:readonly )?(\w+)[!?]?:/gm,
    )) {
      if (campo) campos.add(campo);
    }
  }
  return campos;
}

describe('cobertura del registro de datos sensibles', () => {
  const exceptuados = new Set(
    Object.values(EXCEPCIONES).flat().map(normalizarClave),
  );
  const sinClasificar = (campos: Iterable<string>) =>
    [...campos].filter(
      (c) =>
        PARECE_SENSIBLE.test(normalizarClave(c)) &&
        !reglaDe(c) &&
        !exceptuados.has(normalizarClave(c)),
    );

  it('los campos de los DTO y de las entidades', () => {
    const campos = camposDelCodigo();
    expect(campos.size).toBeGreaterThan(1000);
    expect(sinClasificar(campos)).toEqual([]);
  });

  it('los campos que guarda la auditoría', () => {
    const campos = new Set(
      JSON.stringify(mapaDeAuditoria).match(/(?<="property":")\w+/g),
    );
    expect(campos.size).toBeGreaterThan(500);
    expect(sinClasificar(campos)).toEqual([]);
  });
});
