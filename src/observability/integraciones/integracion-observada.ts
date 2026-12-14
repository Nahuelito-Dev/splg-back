import {
  Injectable,
  Logger,
  type OnApplicationShutdown,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { ContextoDeTraza } from '../../common/traza/contexto-de-traza';
import { sanitizarError } from '../../process-run/domain/sanitizar-error';
import {
  clasificarPorOmision,
  estadoHttpDe,
  textoDeError,
} from './clasificacion';
import {
  OPERACIONES,
  SIN_EMPRESA,
  TOPE_DE_EVENTOS_POR_MINUTO,
  TOPES_DE_DEMORA_MS,
  type ClasificacionDeError,
  type Integracion,
  type ResultadoDeEvento,
  type ResultadoDeLlamada,
  type TipoDeEvento,
} from './integraciones';

/** Cada cuánto se vuelcan a la base los baldes en memoria. */
export const VUELCO_CADA_MS = 60_000;
/** Tope de eventos de webhook sin falla por minuto (el de las fallas es `TOPE_DE_EVENTOS_POR_MINUTO`). */
export const TOPE_DE_WEBHOOKS_OK_POR_MINUTO = 300;
/** Un balde que no se pudo volcar en este tiempo se descarta: la memoria no crece sin tope. */
export const VIGENCIA_DE_UN_BALDE_MS = 15 * 60_000;
/** Cuánto se recuerda un webhook ya visto, y cuántos se recuerdan a la vez. */
export const VIGENCIA_DE_LO_VISTO_MS = 24 * 60 * 60_000;
export const MAXIMO_DE_LO_VISTO = 2000;
const FILAS_POR_LOTE = 200;
/** Valores por fila del `INSERT`: clave (4), cinco contadores, suma y máximo, y cinco baldes de demora. */
export const COLUMNAS_DEL_BALDE = 16;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REFERENCIA_VALIDA = /^[A-Za-z0-9_.:-]{1,80}$/;
const TIPO_DE_REFERENCIA_VALIDO = /^[a-z_]{1,30}$/;

export interface OpcionesDeObservacion<T> {
  /**
   * Clasifica el error que lanzó la llamada. Por omisión: plazo vencido →
   * `timeout`, 401/403 → `rejected`, el resto `error`. Un rechazo de negocio
   * (pago rechazado, correo inválido, objeto que no existe, token de usuario
   * vencido) se devuelve como `business`: la integración respondió bien.
   */
  clasificarError?: (error: unknown) => ClasificacionDeError;
  /**
   * Clasifica lo que devolvió la llamada: `fallback` si el adaptador cayó a su
   * plan B (OSRM → línea recta) y `timeout` si dejó de esperar y siguió sin
   * respuesta (el push de FCM).
   */
  clasificarResultado?: (valor: T) => 'ok' | 'fallback' | 'timeout';
  /** Por qué cayó al plan B (el error que atrapó el adaptador); se guarda saneado en el evento. */
  motivoDelFallback?: () => string | null;
  /** El tipo de evento de una falla (por omisión `call_failed`; el sondeo usa `probe_failed`). Una credencial rechazada sigue siendo `credential_rejected`. */
  tipoDeFalla?: TipoDeEvento;
  /** A qué se refiere la llamada (`payment` + id de Mercado Pago), para la bitácora. Nunca datos personales. */
  ref?: { type: string; id: string };
}

export interface EventoDeIntegracion {
  integration: Integracion;
  operation: string;
  kind: TipoDeEvento;
  outcome: ResultadoDeEvento;
  distributorId?: string | null;
  linked?: boolean;
  httpStatus?: number | null;
  durationMs?: number | null;
  refType?: string | null;
  refId?: string | null;
  error?: string | null;
  responseExcerpt?: string | null;
}

interface Balde {
  integration: Integracion;
  operation: string;
  distributorKey: string;
  bucket: number;
  calls: number;
  errors: number;
  timeouts: number;
  fallbacks: number;
  rejected: number;
  sumMs: number;
  maxMs: number;
  lat: [number, number, number, number, number];
}

const minutoDe = (ms: number): number => Math.floor(ms / 60_000) * 60_000;

/** El balde del histograma de demora: ≤100, ≤300, ≤1000, ≤3000 o más. */
export function indiceDeDemora(ms: number): number {
  const i = TOPES_DE_DEMORA_MS.findIndex((tope) => ms <= tope);
  return i === -1 ? TOPES_DE_DEMORA_MS.length : i;
}

/** Lo que el proveedor contestó, recortado y saneado; sólo se guarda en las fallas. */
export function extractoDeRespuesta(error: unknown): string | null {
  const respuesta = (error as { response?: { data?: unknown } } | null)
    ?.response?.data;
  const cuerpo =
    respuesta ?? (error as { body?: unknown } | null)?.body ?? undefined;
  if (cuerpo === undefined || cuerpo === null) return null;
  const texto = typeof cuerpo === 'string' ? cuerpo : safeJson(cuerpo);
  const limpio = sanitizarError(texto, 1000);
  return limpio === '' ? null : limpio;
}

function safeJson(valor: unknown): string {
  try {
    return JSON.stringify(valor) ?? '';
  } catch {
    return '';
  }
}

/**
 * Envoltorio que usan los adaptadores de servicios externos (DISENO-OBSERVABILIDAD
 * §4.1): mide cada llamada, la clasifica, la suma en un balde por minuto en
 * memoria y registra un evento en las fallas. Los baldes se vuelcan a la base
 * cada minuto (y al apagar) con `INSERT … ON CONFLICT DO UPDATE` sumando, así
 * varias instancias aportan a la misma fila.
 *
 * La observación nunca rompe lo observado: `observar` devuelve o lanza
 * exactamente lo mismo que la función, y un fallo al registrar se loguea y no
 * llega al llamador. El texto que se guarda entra saneado.
 */
@Injectable()
export class IntegracionObservada
  implements OnModuleInit, OnModuleDestroy, OnApplicationShutdown
{
  private readonly logger = new Logger(IntegracionObservada.name);
  private baldes = new Map<string, Balde>();
  private eventosDelMinuto = new Map<string, number>();
  private temporizador: NodeJS.Timeout | null = null;
  private volcando: Promise<void> | null = null;
  private readonly desconocidas = new Set<string>();
  private readonly vistos = new Map<string, number>();

  constructor(@InjectDataSource() private readonly db: DataSource) {}

  onModuleInit(): void {
    this.temporizador = setInterval(() => {
      void this.volcar();
    }, VUELCO_CADA_MS);
    this.temporizador.unref();
  }

  onModuleDestroy(): void {
    if (this.temporizador) clearInterval(this.temporizador);
    this.temporizador = null;
  }

  async onApplicationShutdown(): Promise<void> {
    await this.volcar();
  }

  protected ahora(): number {
    return Date.now();
  }

  /**
   * Corre `fn` midiéndola. Devuelve su valor o lanza su error, sin tocarlos.
   * `distributorId` es la empresa a la que pertenece la llamada, o `null` si es
   * de la plataforma.
   */
  async observar<T>(
    integracion: Integracion,
    operacion: string,
    distributorId: string | null,
    fn: () => Promise<T>,
    opciones: OpcionesDeObservacion<T> = {},
  ): Promise<T> {
    const inicio = this.ahora();
    let valor: T;
    try {
      valor = await fn();
    } catch (error) {
      this.anotarSinRomper(() =>
        this.anotarError(
          integracion,
          operacion,
          distributorId,
          error,
          this.ahora() - inicio,
          opciones,
        ),
      );
      throw error;
    }
    this.anotarSinRomper(() =>
      this.anotarValor(
        integracion,
        operacion,
        distributorId,
        valor,
        this.ahora() - inicio,
        opciones,
      ),
    );
    return valor;
  }

  /** Registra un evento (webhook recibido, sondeo, reproceso). Nunca lanza. */
  registrarEvento(evento: EventoDeIntegracion): void {
    this.anotarSinRomper(() => this.escribirEvento(evento));
  }

  /**
   * ¿Ya se vio esta clave hace poco? La primera vez dice que no y la recuerda
   * (hasta `VIGENCIA_DE_LO_VISTO_MS` y `MAXIMO_DE_LO_VISTO` claves, en memoria
   * de esta instancia). Sirve para marcar un webhook repetido sin tocar cómo
   * se procesa.
   */
  yaVisto(clave: string): boolean {
    const ahora = this.ahora();
    const antes = this.vistos.get(clave);
    if (antes !== undefined && ahora - antes < VIGENCIA_DE_LO_VISTO_MS) {
      return true;
    }
    this.vistos.delete(clave);
    this.vistos.set(clave, ahora);
    if (this.vistos.size > MAXIMO_DE_LO_VISTO) {
      const primera = this.vistos.keys().next();
      if (!primera.done) this.vistos.delete(primera.value);
    }
    return false;
  }

  /** Cuántos baldes hay esperando volcarse (para las pruebas y el diagnóstico). */
  baldesPendientes(): number {
    return this.baldes.size;
  }

  /**
   * Vuelca los baldes a la base. Si falla, los devuelve a la memoria (salvo los
   * que ya son viejos) para el próximo intento; nunca lanza.
   */
  volcar(): Promise<void> {
    this.volcando ??= this.volcarAhora().finally(() => {
      this.volcando = null;
    });
    return this.volcando;
  }

  private async volcarAhora(): Promise<void> {
    const ahora = this.ahora();
    const pendientes = [...this.baldes.values()];
    this.baldes = new Map();
    this.limpiarTopesDeEventos(ahora);
    if (pendientes.length === 0) return;
    // Cada lote se confirma solo: si falla uno, vuelven a la memoria ese y los
    // siguientes, nunca los ya guardados (el próximo volcado los sumaría dos veces).
    let desde = 0;
    try {
      for (; desde < pendientes.length; desde += FILAS_POR_LOTE) {
        await this.insertarLote(
          pendientes.slice(desde, desde + FILAS_POR_LOTE),
        );
      }
    } catch (error) {
      this.logger.warn(
        `No se pudo volcar la telemetría de integraciones: ${sanitizarError(textoDeError(error))}`,
      );
      this.devolver(pendientes.slice(desde), ahora);
    }
  }

  /** Devuelve los baldes a la memoria sumándolos a los que se abrieron mientras tanto. */
  private devolver(pendientes: Balde[], ahora: number): void {
    for (const b of pendientes) {
      if (ahora - b.bucket > VIGENCIA_DE_UN_BALDE_MS) continue;
      const clave = this.claveDeBalde(
        b.integration,
        b.operation,
        b.distributorKey,
        b.bucket,
      );
      const actual = this.baldes.get(clave);
      if (!actual) {
        this.baldes.set(clave, b);
        continue;
      }
      actual.calls += b.calls;
      actual.errors += b.errors;
      actual.timeouts += b.timeouts;
      actual.fallbacks += b.fallbacks;
      actual.rejected += b.rejected;
      actual.sumMs += b.sumMs;
      actual.maxMs = Math.max(actual.maxMs, b.maxMs);
      b.lat.forEach((n, i) => {
        actual.lat[i] += n;
      });
    }
  }

  private async insertarLote(lote: Balde[]): Promise<void> {
    const valores: unknown[] = [];
    const filas = lote.map((b, i) => {
      const base = i * COLUMNAS_DEL_BALDE;
      valores.push(
        b.integration,
        b.operation,
        b.distributorKey,
        new Date(b.bucket),
        b.calls,
        b.errors,
        b.timeouts,
        b.fallbacks,
        b.rejected,
        b.sumMs,
        b.maxMs,
        ...b.lat,
      );
      return `(${Array.from({ length: COLUMNAS_DEL_BALDE }, (_, k) => `$${base + k + 1}`).join(', ')})`;
    });
    await this.db.query(
      `INSERT INTO "integration_call_minute" AS t
         ("integration", "operation", "distributor_key", "bucket", "calls", "errors", "timeouts", "fallbacks", "rejected", "sum_ms", "max_ms", "lat_le_100", "lat_le_300", "lat_le_1000", "lat_le_3000", "lat_gt_3000")
       VALUES ${filas.join(', ')}
       ON CONFLICT ("integration", "operation", "distributor_key", "bucket") DO UPDATE SET
         "calls" = t."calls" + EXCLUDED."calls",
         "errors" = t."errors" + EXCLUDED."errors",
         "timeouts" = t."timeouts" + EXCLUDED."timeouts",
         "fallbacks" = t."fallbacks" + EXCLUDED."fallbacks",
         "rejected" = t."rejected" + EXCLUDED."rejected",
         "sum_ms" = t."sum_ms" + EXCLUDED."sum_ms",
         "max_ms" = GREATEST(t."max_ms", EXCLUDED."max_ms"),
         "lat_le_100" = t."lat_le_100" + EXCLUDED."lat_le_100",
         "lat_le_300" = t."lat_le_300" + EXCLUDED."lat_le_300",
         "lat_le_1000" = t."lat_le_1000" + EXCLUDED."lat_le_1000",
         "lat_le_3000" = t."lat_le_3000" + EXCLUDED."lat_le_3000",
         "lat_gt_3000" = t."lat_gt_3000" + EXCLUDED."lat_gt_3000"`,
      valores,
    );
  }

  private anotarError(
    integracion: Integracion,
    operacion: string,
    distributorId: string | null,
    error: unknown,
    ms: number,
    opciones: OpcionesDeObservacion<never>,
  ): void {
    const clase = (opciones.clasificarError ?? clasificarPorOmision)(error);
    const estado = estadoHttpDe(error);
    if (clase === 'business') {
      this.sumar(integracion, operacion, distributorId, 'ok', ms);
      return;
    }
    this.sumar(integracion, operacion, distributorId, clase, ms);
    this.escribirEvento({
      integration: integracion,
      operation: operacion,
      kind:
        clase === 'rejected'
          ? 'credential_rejected'
          : (opciones.tipoDeFalla ?? 'call_failed'),
      outcome: clase === 'timeout' ? 'timeout' : 'error',
      distributorId,
      httpStatus: estado,
      durationMs: ms,
      refType: opciones.ref?.type,
      refId: opciones.ref?.id,
      error: sanitizarError(textoDeError(error)),
      responseExcerpt: extractoDeRespuesta(error),
    });
  }

  private anotarValor<T>(
    integracion: Integracion,
    operacion: string,
    distributorId: string | null,
    valor: T,
    ms: number,
    opciones: OpcionesDeObservacion<T>,
  ): void {
    const resultado = opciones.clasificarResultado?.(valor) ?? 'ok';
    this.sumar(integracion, operacion, distributorId, resultado, ms);
    if (resultado === 'ok') return;
    this.escribirEvento({
      integration: integracion,
      operation: operacion,
      kind: resultado === 'fallback' ? 'fallback' : 'call_failed',
      outcome: resultado === 'fallback' ? 'ok' : 'timeout',
      distributorId,
      durationMs: ms,
      refType: opciones.ref?.type,
      refId: opciones.ref?.id,
      error:
        resultado === 'timeout'
          ? 'Sin respuesta a tiempo'
          : (opciones.motivoDelFallback?.() ?? null),
    });
  }

  private sumar(
    integracion: Integracion,
    operacion: string,
    distributorId: string | null,
    resultado: ResultadoDeLlamada,
    ms: number,
  ): void {
    if (!this.operacionConocida(integracion, operacion)) return;
    const clave = this.empresaDe(distributorId);
    const minuto = minutoDe(this.ahora());
    const id = this.claveDeBalde(integracion, operacion, clave, minuto);
    let b = this.baldes.get(id);
    if (!b) {
      b = {
        integration: integracion,
        operation: operacion,
        distributorKey: clave,
        bucket: minuto,
        calls: 0,
        errors: 0,
        timeouts: 0,
        fallbacks: 0,
        rejected: 0,
        sumMs: 0,
        maxMs: 0,
        lat: [0, 0, 0, 0, 0],
      };
      this.baldes.set(id, b);
    }
    const dur = Math.max(0, Math.round(ms));
    b.calls += 1;
    if (resultado === 'error') b.errors += 1;
    if (resultado === 'timeout') b.timeouts += 1;
    if (resultado === 'fallback') b.fallbacks += 1;
    if (resultado === 'rejected') b.rejected += 1;
    b.sumMs += dur;
    b.maxMs = Math.max(b.maxMs, dur);
    b.lat[indiceDeDemora(dur)] += 1;
  }

  private escribirEvento(e: EventoDeIntegracion): void {
    if (!this.operacionConocida(e.integration, e.operation)) return;
    const ahora = this.ahora();
    if (!this.hayLugarParaEvento(e, ahora)) return;
    const refType =
      e.refType && TIPO_DE_REFERENCIA_VALIDO.test(e.refType) ? e.refType : null;
    const refId =
      refType && e.refId && REFERENCIA_VALIDA.test(e.refId) ? e.refId : null;
    const empresa =
      e.distributorId && UUID.test(e.distributorId) ? e.distributorId : null;
    const entrada = [
      e.integration,
      e.operation,
      e.kind,
      empresa,
      e.linked ?? true,
      e.outcome,
      e.httpStatus ?? null,
      e.durationMs === null || e.durationMs === undefined
        ? null
        : Math.max(0, Math.round(e.durationMs)),
      refId ? refType : null,
      refId,
      e.error ? sanitizarError(e.error) : null,
      e.responseExcerpt ? sanitizarError(e.responseExcerpt, 1000) : null,
      ContextoDeTraza.traceIdActual(),
      new Date(ahora),
    ];
    this.db
      .query(
        `INSERT INTO "integration_event"
           ("integration", "operation", "kind", "distributor_id", "linked", "outcome", "http_status", "duration_ms", "ref_type", "ref_id", "error", "response_excerpt", "trace_id", "created_at")
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        entrada,
      )
      .catch((error: unknown) => {
        this.logger.warn(
          `No se pudo guardar un evento de ${e.integration}: ${sanitizarError(textoDeError(error))}`,
        );
      });
  }

  /** El tope por integración, operación y minuto: una caída no puede llenar la tabla. */
  private hayLugarParaEvento(e: EventoDeIntegracion, ahora: number): boolean {
    const normal = e.kind === 'webhook_received' && e.outcome === 'ok';
    const tope = normal
      ? TOPE_DE_WEBHOOKS_OK_POR_MINUTO
      : TOPE_DE_EVENTOS_POR_MINUTO;
    const clave = `${e.integration}|${e.operation}|${normal ? 'ok' : 'falla'}|${minutoDe(ahora)}`;
    const usados = this.eventosDelMinuto.get(clave) ?? 0;
    if (usados >= tope) return false;
    this.eventosDelMinuto.set(clave, usados + 1);
    return true;
  }

  private limpiarTopesDeEventos(ahora: number): void {
    const actual = minutoDe(ahora);
    for (const clave of this.eventosDelMinuto.keys()) {
      if (Number(clave.slice(clave.lastIndexOf('|') + 1)) < actual) {
        this.eventosDelMinuto.delete(clave);
      }
    }
  }

  private operacionConocida(
    integracion: Integracion,
    operacion: string,
  ): boolean {
    if (OPERACIONES[integracion]?.includes(operacion)) return true;
    const clave = `${integracion}|${operacion.slice(0, 40)}`;
    if (!this.desconocidas.has(clave)) {
      this.desconocidas.add(clave);
      this.logger.warn(`Operación fuera del vocabulario: ${clave}`);
    }
    return false;
  }

  private empresaDe(distributorId: string | null): string {
    return distributorId && UUID.test(distributorId)
      ? distributorId.toLowerCase()
      : SIN_EMPRESA;
  }

  private claveDeBalde(
    integracion: string,
    operacion: string,
    empresa: string,
    minuto: number,
  ): string {
    return `${integracion}|${operacion}|${empresa}|${minuto}`;
  }

  /** La observación nunca rompe lo observado. */
  private anotarSinRomper(accion: () => void): void {
    try {
      accion();
    } catch (error) {
      this.logger.warn(
        `No se pudo registrar la llamada: ${sanitizarError(textoDeError(error))}`,
      );
    }
  }
}
