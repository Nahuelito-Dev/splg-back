/**
 * Registro central de los datos que el modo soporte oculta (§4.6 del diseño):
 * qué claves de una respuesta son sensibles y con qué máscara salen. La prueba
 * `datos-sensibles.cobertura.spec.ts` recorre los campos de los DTO, las
 * entidades y la auditoría, y falla si aparece uno que parece sensible y no
 * figura ni acá ni en sus excepciones.
 */
export type ReglaSensible =
  | 'telefono'
  | 'correo'
  | 'documento'
  | 'direccion'
  | 'coordenada'
  | 'nacimiento'
  | 'recorrido'
  | 'oculto'
  | 'texto'
  | 'bancario'
  | 'credencial';

/** Salen ocultos aunque la empresa haya aprobado el alcance `personal_data`. */
const SIEMPRE: ReadonlySet<ReglaSensible> = new Set(['bancario', 'credencial']);

/** Dónde queda algo: en un depósito es de la empresa y no de una persona. */
const DE_LUGAR: ReadonlySet<ReglaSensible> = new Set([
  'direccion',
  'coordenada',
]);

/** Datos de contacto: en la ficha de la empresa son los comerciales. */
const DE_CONTACTO: ReadonlySet<ReglaSensible> = new Set([
  'telefono',
  'correo',
  'direccion',
  'coordenada',
  'documento',
]);

export const CLAVES_POR_REGLA: Record<ReglaSensible, readonly string[]> = {
  telefono: [
    'phone',
    'phoneNumber',
    'customerPhone',
    'adminPhone',
    'emergencyContactPhone',
    'whatsapp',
    'telefono',
  ],
  correo: [
    'email',
    'personalEmail',
    'customerEmail',
    'contactEmail',
    'adminEmail',
    'firstAdminEmail',
    'driverEmail',
    'currentEmail',
    'newEmail',
    'recipientEmail',
    'correo',
  ],
  documento: [
    'dni',
    'document',
    'documentNumber',
    'receiverDocument',
    'cuil',
    'cuit',
    'taxId',
    'payeeTaxId',
    'numeroDeDocumento',
  ],
  direccion: [
    'address',
    'addressLine',
    'street',
    'formattedAddress',
    'fromAddress',
    'toAddress',
    'deliveryAddress',
    'postalCode',
    'direccion',
    'domicilio',
  ],
  coordenada: [
    'lat',
    'lng',
    'latitude',
    'longitude',
    'deliveryLatitude',
    'deliveryLongitude',
    'latLng',
    'latLang',
    'actualLocation',
    'location',
  ],
  nacimiento: ['birthDate', 'fechaDeNacimiento'],
  recorrido: ['encodedPolyline'],
  oculto: [
    'floor',
    'apartment',
    'additionalInstructions',
    'deliveryInstructions',
    'contactName',
    'emergencyContactName',
    'emergencyContactRelationship',
    'receiverName',
    'receiverRelationship',
    'relationship',
    'destinatario',
    'titular',
    'ip',
  ],
  texto: [
    'ackMessage',
    'body',
    'cancelReason',
    'cancellationReason',
    'closeNote',
    'closeReason',
    'closedReason',
    'comment',
    'customerNotes',
    'decisionNote',
    'deliveryNotes',
    'description',
    'detail',
    'differenceNote',
    'discardNote',
    'discardReason',
    'error',
    'errorMessage',
    'escalationReason',
    'escalationText',
    'failureReason',
    'hiddenReason',
    'lastError',
    'lastFailureNote',
    'lastMessagePreview',
    'lastNote',
    'lastReason',
    'message',
    'mpDescription',
    'note',
    'notes',
    'odometerCorrectionNote',
    'paymentMethodDetail',
    'paymentResolutionNote',
    'paymentStatusDetail',
    'previousBody',
    'reason',
    'rejectionReason',
    'removedNote',
    'removedReason',
    'resolutionNote',
    'responseNote',
    'statusDetail',
    'statusNote',
    'subject',
    'summary',
    'terminationReason',
    'text',
    'title',
    'transitionReason',
    'voidReason',
  ],
  bancario: [
    'cbu',
    'alias',
    'bankCbu',
    'bankAlias',
    'bankHolder',
    'paymentCbu',
    'paymentAlias',
    'paymentHolder',
  ],
  credencial: [
    'accessToken',
    'accessTokenEncrypted',
    'refreshToken',
    'idToken',
    'token',
    'notificationToken',
    'password',
    'clientSecret',
    'webhookSecret',
    'webhookSecretEncrypted',
    'lockToken',
  ],
};

/** `phone_number`, `phoneNumber` y `PHONE_NUMBER` son la misma clave. */
export const normalizarClave = (clave: string): string =>
  clave.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();

const REGLA_DE: ReadonlyMap<string, ReglaSensible> = new Map(
  Object.entries(CLAVES_POR_REGLA).flatMap(([regla, claves]) =>
    claves.map((c) => [normalizarClave(c), regla as ReglaSensible] as const),
  ),
);

/** La regla de una clave; de `address.street` cuenta el último tramo. */
export function reglaDe(clave: string): ReglaSensible | undefined {
  return (
    REGLA_DE.get(normalizarClave(clave)) ??
    REGLA_DE.get(normalizarClave(clave.split('.').at(-1) ?? ''))
  );
}

const OCULTO = '****';

const correoOculto = (correo: string): string => {
  const limpio = correo.trim();
  const arroba = limpio.lastIndexOf('@');
  if (arroba <= 0) return OCULTO;
  const dominio = limpio.slice(arroba + 1);
  const punto = dominio.indexOf('.');
  const extension = punto > 0 ? dominio.slice(punto) : '';
  return `${limpio[0]}***@${dominio[0] ?? ''}***${extension}`;
};

/** Sólo los últimos dígitos, y nunca más de un tercio de los que tiene. */
const finalDe = (valor: string, cuantos: number): string => {
  const digitos = valor.replace(/\D/g, '');
  const visibles = Math.min(cuantos, Math.floor(digitos.length / 3));
  return visibles > 0 ? `${OCULTO}${digitos.slice(-visibles)}` : OCULTO;
};

/**
 * En un texto libre se tapan los correos y los números largos (teléfonos,
 * documentos, CBU). Se respetan los ids, las fechas, los importes con `$` y los
 * códigos con prefijo de letras, que son lo que el soporte necesita leer.
 */
const EN_TEXTO =
  /([0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}|\b\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?|\$\s?\d[\d.,]*|\b[A-Z]{2,}-\d[\d-]*)|([^\s<>"'(),;:]+@[^\s<>"'(),;]+\.[^\s<>"'(),;]+)|(\+?\d(?:[\s\-().]*\d){6,})/g;

export const limpiarTexto = (texto: string): string =>
  texto.replace(
    EN_TEXTO,
    (todo, conservar?: string, correo?: string, numero?: string) => {
      if (conservar !== undefined) return todo;
      if (correo !== undefined) return correoOculto(correo);
      return finalDe(numero ?? '', 2);
    },
  );

/** Dos decimales: alcanza para ubicar la zona (≈ 1 km), no la puerta. */
const redondear = (n: number): number => Math.round(n * 100) / 100;

const PAR_DE_COORDENADAS = /^\s*-?\d{1,3}(\.\d+)?\s*,\s*-?\d{1,3}(\.\d+)?\s*$/;
const COORDENADA = /^\s*-?\d{1,3}(\.\d+)?\s*$/;

function coordenadaGruesa(valor: string | number): string | number {
  if (typeof valor === 'number') return redondear(valor);
  if (PAR_DE_COORDENADAS.test(valor))
    return valor
      .split(',')
      .map((n) => redondear(Number(n)))
      .join(',');
  if (COORDENADA.test(valor)) return String(redondear(Number(valor)));
  // `location` también es el lugar de un siniestro, escrito a mano.
  return valor.replace(/\d+/g, '***');
}

function aplicar(
  regla: ReglaSensible,
  valor: string | number,
): string | number | null {
  const texto = String(valor);
  // La auditoría guarda los booleanos como texto: `email: true` es una preferencia.
  if (/^\s*(true|false)?\s*$/.test(texto)) return valor;
  switch (regla) {
    case 'telefono':
      return finalDe(texto, 2);
    case 'documento':
      return finalDe(texto, 3);
    case 'correo':
      return correoOculto(texto);
    case 'direccion':
      return texto.replace(/\d+/g, '***');
    case 'coordenada':
      return coordenadaGruesa(valor);
    case 'texto':
      return typeof valor === 'number' ? valor : limpiarTexto(valor);
    case 'bancario':
      return finalDe(texto, 4);
    case 'nacimiento':
    case 'recorrido':
      return null;
    case 'oculto':
    case 'credencial':
      return OCULTO;
  }
}

export interface OpcionesDeEnmascarado {
  /** La empresa aprobó `personal_data`: sólo se oculta lo de siempre. */
  conDatosPersonales: boolean;
  /** La cuenta de quien mira: sus propios datos no se ocultan. */
  userIdPropio?: string;
}

/** Cómo se llama el campo en un par «campo / valor» (auditoría, lector de documentos). */
const NOMBRES_DE_CAMPO = ['field', 'nombre'] as const;
const VALORES_DE_CAMPO: ReadonlySet<string> = new Set(
  ['oldValue', 'newValue', 'value', 'valor', 'expected', 'read'].map(
    normalizarClave,
  ),
);
/** Lo que hereda la regla de la clave que lo contiene: `{ phone: { from, to } }`. */
const VALORES_HEREDADOS: ReadonlySet<string> = new Set([
  'from',
  'to',
  'old',
  'new',
  'before',
  'after',
]);

interface Contexto {
  opciones: OpcionesDeEnmascarado;
  vistos: WeakMap<object, unknown>;
}

/** Se copian los objetos con campos; fechas, archivos y demás pasan como están. */
function tieneCampos(valor: object): valor is Record<string, unknown> {
  return !(
    valor instanceof Date ||
    valor instanceof Map ||
    valor instanceof Set ||
    ArrayBuffer.isView(valor) ||
    'pipe' in valor ||
    'getStream' in valor
  );
}

/**
 * Copia de `valor` con los datos sensibles ocultos. No toca el original (puede
 * ser una entidad viva o algo guardado en caché) y conserva el prototipo, así
 * sirve igual para una respuesta ya serializada, una fila de un exporte o un
 * objeto de GraphQL.
 */
export function enmascararDatos<T>(
  valor: T,
  opciones: OpcionesDeEnmascarado,
): T {
  return copiar(valor, undefined, {
    opciones,
    vistos: new WeakMap(),
  }) as T;
}

function copiar(
  valor: unknown,
  regla: ReglaSensible | undefined,
  ctx: Contexto,
  deEmpresa = false,
): unknown {
  if (typeof valor === 'string' || typeof valor === 'number') {
    if (!regla) return valor;
    if (ctx.opciones.conDatosPersonales && !SIEMPRE.has(regla)) return valor;
    return aplicar(regla, valor);
  }
  if (typeof valor !== 'object' || valor === null) return valor;
  if (Array.isArray(valor))
    return valor.map((v) => copiar(v, regla, ctx, deEmpresa));
  if (valor instanceof Date)
    return regla === 'nacimiento' && !ctx.opciones.conDatosPersonales
      ? null
      : valor;
  if (!tieneCampos(valor)) return valor;
  return copiarObjeto(valor, regla, ctx, deEmpresa);
}

function copiarObjeto(
  objeto: Record<string, unknown>,
  heredada: ReglaSensible | undefined,
  ctx: Contexto,
  deEmpresa: boolean,
): unknown {
  const visto = ctx.vistos.get(objeto);
  if (visto) return visto;
  const { userIdPropio } = ctx.opciones;
  if (userIdPropio && objeto.user_id === userIdPropio) return objeto;

  const copia = Object.create(
    Object.getPrototypeOf(objeto) as object,
  ) as Record<string, unknown>;
  ctx.vistos.set(objeto, copia);

  const campo = NOMBRES_DE_CAMPO.map((n) => objeto[n]).find(
    (n): n is string => typeof n === 'string',
  );
  const esLaEmpresa = 'legal_name' in objeto;
  const esUnDeposito =
    deEmpresa || ('warehouseId' in objeto && 'locationId' in objeto);

  for (const [clave, valor] of Object.entries(objeto)) {
    const normalizada = normalizarClave(clave);
    let regla = reglaDe(clave);
    if (campo !== undefined && VALORES_DE_CAMPO.has(normalizada)) {
      copia[clave] = copiarValorDeCampo(valor, reglaDe(campo), ctx);
      continue;
    }
    if (!regla && heredada && VALORES_HEREDADOS.has(normalizada))
      regla = heredada;
    if (regla && esUnDeposito && DE_LUGAR.has(regla)) regla = undefined;
    if (regla && esLaEmpresa && DE_CONTACTO.has(regla)) regla = undefined;
    copia[clave] = copiar(valor, regla, ctx, normalizada === 'warehouse');
  }
  return copia;
}

/** El valor de un campo auditado: puede ser un objeto guardado como texto JSON. */
function copiarValorDeCampo(
  valor: unknown,
  regla: ReglaSensible | undefined,
  ctx: Contexto,
): unknown {
  if (typeof valor === 'string' && /^\s*[[{]/.test(valor)) {
    try {
      return JSON.stringify(copiar(JSON.parse(valor), regla, ctx));
    } catch {
      return copiar(valor, regla ?? 'texto', ctx);
    }
  }
  return copiar(valor, regla, ctx);
}
