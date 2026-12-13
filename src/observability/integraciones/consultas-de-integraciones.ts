import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { conCodigo } from '../../common/errors/con-codigo';
import { IntegracionesConfiguradas } from './configuracion-de-integraciones';
import {
  VENTANA_DEL_ESTADO_MIN,
  estadoDeLaIntegracion,
  p95Aproximado,
  tasaDeError,
  type EstadoDeIntegracion,
} from './estado-de-integracion';
import { IntegracionObservada } from './integracion-observada';
import {
  ETIQUETA_DE_INTEGRACION,
  INTEGRACIONES,
  SIN_EMPRESA,
  esSondeable,
  type Integracion,
} from './integraciones';
import type {
  CompanyIntegrationsDto,
  CompanyIntegrationUsageDto,
  IntegrationCompanyDto,
  IntegrationDetailDto,
  IntegrationEventDto,
  IntegrationEventsResponseDto,
  IntegrationRangeQueryDto,
  IntegrationSeriesPointDto,
  IntegrationSummaryDto,
  QueryIntegrationEventsDto,
} from './dto/integraciones.dto';

export const CODIGOS_DE_INTEGRACIONES = {
  INTEGRATION_UNKNOWN: 'INTEGRATION_UNKNOWN',
  INVALID_RANGE: 'INVALID_RANGE',
  COMPANY_NOT_FOUND: 'COMPANY_NOT_FOUND',
} as const;

/** Lo más que abarca una consulta de serie o de bitácora. */
export const RANGO_MAXIMO_DIAS = 31;
/** Pasado este rango la serie va por día y no por hora. */
export const RANGO_POR_HORA_DIAS = 7;
const DIA_MS = 24 * 3600_000;
/** Cuánto vale «rechazada hace poco» para la credencial de una empresa. */
const CREDENCIAL_RECHAZADA_HORAS = 1;
/** Integraciones que se muestran por empresa en el detalle. */
const CON_DETALLE_POR_EMPRESA: readonly Integracion[] = [
  'mercadopago',
  'document_reader',
];

const TIPOS_DE_FALLA = ['call_failed', 'credential_rejected', 'probe_failed'];

type Histograma = [number, number, number, number, number];

interface FilaDeVentana {
  integration: Integracion;
  calls: number;
  total: number;
  fails: number;
  fallbacks: number;
  l1: number;
  l2: number;
  l3: number;
  l4: number;
  l5: number;
  max_ms: number;
  companies_with_errors: number;
}

interface FilaDeFalla {
  integration: Integracion;
  created_at: Date;
  error: string | null;
}

interface FilaDeSondeo {
  integration: Integracion;
  kind: string;
}

interface FilaDeSerie {
  bucket: Date;
  operation: string;
  calls: number;
  errors: number;
  timeouts: number;
  fallbacks: number;
  rejected: number;
  sum_ms: number;
  max_ms: number;
  l1: number;
  l2: number;
  l3: number;
  l4: number;
  l5: number;
}

interface FilaPorEmpresa extends Omit<FilaDeSerie, 'bucket' | 'operation'> {
  distributor_id: string;
  name: string | null;
}

interface FilaDeEvento {
  event_id: string;
  integration: string;
  operation: string;
  kind: string;
  outcome: string;
  distributor_id: string | null;
  distributor_name: string | null;
  linked: boolean;
  http_status: number | null;
  duration_ms: number | null;
  ref_type: string | null;
  ref_id: string | null;
  error: string | null;
  response_excerpt: string | null;
  trace_id: string | null;
  created_at: Date;
}

const histograma = (f: {
  l1: number;
  l2: number;
  l3: number;
  l4: number;
  l5: number;
}): Histograma => [f.l1, f.l2, f.l3, f.l4, f.l5].map(Number) as Histograma;

const COLUMNAS_DE_EVENTO = `e."event_id", e."integration", e."operation", e."kind", e."outcome", e."distributor_id", d."name" AS distributor_name, e."linked", e."http_status", e."duration_ms", e."ref_type", e."ref_id", e."error", e."response_excerpt", e."trace_id", e."created_at"`;

function aEvento(f: FilaDeEvento): IntegrationEventDto {
  return {
    eventId: f.event_id,
    integration: f.integration,
    operation: f.operation,
    kind: f.kind,
    outcome: f.outcome,
    distributorId: f.distributor_id,
    distributorName: f.distributor_name,
    linked: f.linked,
    httpStatus: f.http_status,
    durationMs: f.duration_ms,
    refType: f.ref_type,
    refId: f.ref_id,
    error: f.error,
    responseExcerpt: f.response_excerpt,
    traceId: f.trace_id,
    createdAt: f.created_at,
  };
}

/**
 * Lo que la plataforma lee de las integraciones (DISENO-OBSERVABILIDAD §7.3):
 * el estado de cada una, su serie, la bitácora de eventos y lo de una empresa.
 * Todo sale de `integration_call_minute` e `integration_event`; antes de leer se
 * vuelcan los baldes de esta instancia para que la lectura no se atrase.
 */
@Injectable()
export class ConsultasDeIntegraciones {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly observada: IntegracionObservada,
    private readonly configuradas: IntegracionesConfiguradas,
  ) {}

  /** El estado de cada integración. */
  async resumen(ahora: Date = new Date()): Promise<IntegrationSummaryDto[]> {
    await this.observada.volcar();
    const desde = new Date(ahora.getTime() - VENTANA_DEL_ESTADO_MIN * 60_000);
    const [ventana, fallas, sondeos] = await Promise.all([
      this.db.query<FilaDeVentana[]>(
        `SELECT "integration",
                SUM("calls" - CASE WHEN "distributor_key" <> $2 THEN "rejected" ELSE 0 END)::int AS calls,
                SUM("calls")::int AS total,
                SUM("errors" + "timeouts" + CASE WHEN "distributor_key" = $2 THEN "rejected" ELSE 0 END)::int AS fails,
                SUM("fallbacks")::int AS fallbacks,
                SUM("lat_le_100")::int AS l1, SUM("lat_le_300")::int AS l2, SUM("lat_le_1000")::int AS l3,
                SUM("lat_le_3000")::int AS l4, SUM("lat_gt_3000")::int AS l5,
                MAX("max_ms")::int AS max_ms,
                COUNT(DISTINCT "distributor_key") FILTER (
                  WHERE "distributor_key" <> $2 AND ("errors" + "timeouts" + "rejected") > 0
                )::int AS companies_with_errors
           FROM "integration_call_minute"
          WHERE "bucket" >= $1
          GROUP BY "integration"`,
        [desde, SIN_EMPRESA],
      ),
      this.db.query<FilaDeFalla[]>(
        `SELECT DISTINCT ON ("integration") "integration", "created_at", "error"
           FROM "integration_event"
          WHERE "kind" = ANY($1)
          ORDER BY "integration", "created_at" DESC`,
        [TIPOS_DE_FALLA],
      ),
      this.db.query<FilaDeSondeo[]>(
        `SELECT DISTINCT ON ("integration") "integration", "kind"
           FROM "integration_event"
          WHERE "operation" = 'probe' AND "created_at" >= $1
            AND "kind" IN ('probe_failed', 'credential_rejected', 'probe_recovered')
          ORDER BY "integration", "created_at" DESC`,
        [desde],
      ),
    ]);
    const ultimosOk = await this.db.query<
      Array<{ integration: Integracion; last_ok_at: Date }>
    >(
      `SELECT "integration", MAX("bucket") AS last_ok_at
         FROM "integration_call_minute"
        WHERE "calls" - "errors" - "timeouts" - "rejected" > 0
        GROUP BY "integration"`,
    );
    return Promise.all(
      INTEGRACIONES.map(async (integracion) => {
        const v = ventana.find((f) => f.integration === integracion);
        const falla = fallas.find((f) => f.integration === integracion);
        const sondeo = sondeos.find((f) => f.integration === integracion);
        const medicion = {
          configurada: await this.configuradas.estaConfigurada(integracion),
          llamadas: Number(v?.calls ?? 0),
          fallas: Number(v?.fails ?? 0),
          llamadasTotales: Number(v?.total ?? 0),
          fallbacks: Number(v?.fallbacks ?? 0),
          p95Ms: v ? p95Aproximado(histograma(v), Number(v.max_ms)) : null,
          ultimoSondeoFallo: sondeo ? sondeo.kind !== 'probe_recovered' : null,
        };
        return {
          integration: integracion,
          label: ETIQUETA_DE_INTEGRACION[integracion],
          state: estadoDeLaIntegracion(integracion, medicion),
          probeable: esSondeable(integracion),
          lastOkAt:
            ultimosOk.find((f) => f.integration === integracion)?.last_ok_at ??
            null,
          lastErrorAt: falla?.created_at ?? null,
          lastError: falla?.error ?? null,
          calls15m: medicion.llamadasTotales,
          errorRate15m: Number(
            tasaDeError(medicion.llamadas, medicion.fallas).toFixed(4),
          ),
          p95Ms15m: medicion.p95Ms,
          fallbacks15m: medicion.fallbacks,
          companiesWithErrors: Number(v?.companies_with_errors ?? 0),
        };
      }),
    );
  }

  /** El estado de una integración (el de su fila del resumen). */
  async estadoDe(integracion: Integracion): Promise<EstadoDeIntegracion> {
    const fila = (await this.resumen()).find(
      (r) => r.integration === integracion,
    );
    return (fila?.state ?? 'unknown') as EstadoDeIntegracion;
  }

  /** La serie por hora (o por día si pasa de 7 días), por operación, y por empresa en Mercado Pago y el lector. */
  async detalle(
    integracion: Integracion,
    q: IntegrationRangeQueryDto,
    ahora: Date = new Date(),
  ): Promise<IntegrationDetailDto> {
    const { desde, hasta } = this.rango(q, ahora);
    await this.observada.volcar();
    const granularidad =
      hasta.getTime() - desde.getTime() > RANGO_POR_HORA_DIAS * DIA_MS
        ? 'day'
        : 'hour';
    const filtroEmpresa = q.distributorId ? 'AND "distributor_key" = $4' : '';
    const valores: unknown[] = [integracion, desde, hasta];
    if (q.distributorId) valores.push(q.distributorId);
    const [serie, porEmpresa] = await Promise.all([
      this.db.query<FilaDeSerie[]>(
        `SELECT date_trunc('${granularidad}', "bucket", 'UTC') AS bucket, "operation",
                SUM("calls")::int AS calls, SUM("errors")::int AS errors, SUM("timeouts")::int AS timeouts,
                SUM("fallbacks")::int AS fallbacks, SUM("rejected")::int AS rejected,
                SUM("sum_ms")::bigint AS sum_ms, MAX("max_ms")::int AS max_ms,
                SUM("lat_le_100")::int AS l1, SUM("lat_le_300")::int AS l2, SUM("lat_le_1000")::int AS l3,
                SUM("lat_le_3000")::int AS l4, SUM("lat_gt_3000")::int AS l5
           FROM "integration_call_minute"
          WHERE "integration" = $1 AND "bucket" >= $2 AND "bucket" < $3 ${filtroEmpresa}
          GROUP BY 1, 2
          ORDER BY 1, 2`,
        valores,
      ),
      CON_DETALLE_POR_EMPRESA.includes(integracion)
        ? this.db.query<FilaPorEmpresa[]>(
            `SELECT m."distributor_key" AS distributor_id, d."name",
                    SUM(m."calls")::int AS calls, SUM(m."errors")::int AS errors, SUM(m."timeouts")::int AS timeouts,
                    SUM(m."fallbacks")::int AS fallbacks, SUM(m."rejected")::int AS rejected,
                    SUM(m."sum_ms")::bigint AS sum_ms, MAX(m."max_ms")::int AS max_ms,
                    SUM(m."lat_le_100")::int AS l1, SUM(m."lat_le_300")::int AS l2, SUM(m."lat_le_1000")::int AS l3,
                    SUM(m."lat_le_3000")::int AS l4, SUM(m."lat_gt_3000")::int AS l5
               FROM "integration_call_minute" m
               LEFT JOIN "distributor" d ON d."distributor_id" = m."distributor_key"
              WHERE m."integration" = $1 AND m."bucket" >= $2 AND m."bucket" < $3
                AND m."distributor_key" <> '${SIN_EMPRESA}' ${filtroEmpresa.replace('"distributor_key"', 'm."distributor_key"')}
              GROUP BY m."distributor_key", d."name"
              ORDER BY SUM(m."errors" + m."timeouts" + m."rejected") DESC, SUM(m."calls") DESC
              LIMIT 100`,
            valores,
          )
        : Promise.resolve<FilaPorEmpresa[]>([]),
    ]);
    return {
      integration: integracion,
      label: ETIQUETA_DE_INTEGRACION[integracion],
      from: desde,
      to: hasta,
      granularity: granularidad,
      series: serie.map(
        (f): IntegrationSeriesPointDto => ({
          bucket: f.bucket,
          operation: f.operation,
          calls: Number(f.calls),
          errors: Number(f.errors),
          timeouts: Number(f.timeouts),
          fallbacks: Number(f.fallbacks),
          rejected: Number(f.rejected),
          avgMs:
            Number(f.calls) > 0
              ? Math.round(Number(f.sum_ms) / Number(f.calls))
              : null,
          p95Ms: p95Aproximado(histograma(f), Number(f.max_ms)),
        }),
      ),
      byCompany: porEmpresa.map(
        (f): IntegrationCompanyDto => ({
          distributorId: f.distributor_id,
          name: f.name,
          calls: Number(f.calls),
          errors: Number(f.errors),
          timeouts: Number(f.timeouts),
          fallbacks: Number(f.fallbacks),
          rejected: Number(f.rejected),
          p95Ms: p95Aproximado(histograma(f), Number(f.max_ms)),
        }),
      ),
    };
  }

  /** La bitácora de una integración, de lo más nuevo a lo más viejo. */
  async eventos(
    integracion: Integracion,
    q: QueryIntegrationEventsDto,
    ahora: Date = new Date(),
  ): Promise<IntegrationEventsResponseDto> {
    const { desde, hasta } = this.rango(q, ahora);
    await this.observada.volcar();
    const condiciones = [
      'e."integration" = $1',
      'e."created_at" >= $2',
      'e."created_at" < $3',
    ];
    const valores: unknown[] = [integracion, desde, hasta];
    const agregar = (condicion: string, valor: unknown): void => {
      valores.push(valor);
      condiciones.push(condicion.replace('?', `$${valores.length}`));
    };
    if (q.outcome) agregar('e."outcome" = ?', q.outcome);
    if (q.distributorId) agregar('e."distributor_id" = ?', q.distributorId);
    if (q.linked !== undefined) agregar('e."linked" = ?', q.linked);
    const donde = condiciones.join(' AND ');
    const [filas, [{ total }]] = await Promise.all([
      this.db.query<FilaDeEvento[]>(
        `SELECT ${COLUMNAS_DE_EVENTO}
           FROM "integration_event" e
           LEFT JOIN "distributor" d ON d."distributor_id" = e."distributor_id"
          WHERE ${donde}
          ORDER BY e."created_at" DESC, e."event_id"
          LIMIT ${Number(q.limit)} OFFSET ${Number(q.offset)}`,
        valores,
      ),
      this.db.query<Array<{ total: number }>>(
        `SELECT COUNT(*)::int AS total FROM "integration_event" e WHERE ${donde}`,
        valores,
      ),
    ]);
    return {
      items: filas.map(aEvento),
      total: Number(total),
      limit: q.limit,
      offset: q.offset,
    };
  }

  /** Lo de ESTA empresa: su cuenta de Mercado Pago (sin credenciales) y cuánto usó cada servicio. */
  async deLaEmpresa(
    distributorId: string,
    ahora: Date = new Date(),
  ): Promise<CompanyIntegrationsDto> {
    const existe = await this.db.query<unknown[]>(
      `SELECT 1 FROM "distributor" WHERE "distributor_id" = $1 AND "deletedAt" IS NULL`,
      [distributorId],
    );
    if (existe.length === 0) {
      throw conCodigo(
        NotFoundException,
        404,
        'La empresa no existe o está dada de baja',
        CODIGOS_DE_INTEGRACIONES.COMPANY_NOT_FOUND,
      );
    }
    await this.observada.volcar();
    const hace24h = new Date(ahora.getTime() - DIA_MS);
    const haceUnaHora = new Date(
      ahora.getTime() - CREDENCIAL_RECHAZADA_HORAS * 3600_000,
    );
    const [cuenta, webhook, rechazada, errores, uso] = await Promise.all([
      this.db.query<Array<{ verified_at: Date }>>(
        `SELECT "verified_at" FROM "distributor_mercadopago_credentials"
          WHERE "distributor_id" = $1 AND "active" = true`,
        [distributorId],
      ),
      this.db.query<Array<{ created_at: Date; outcome: string }>>(
        `SELECT "created_at", "outcome" FROM "integration_event"
          WHERE "integration" = 'mercadopago' AND "kind" = 'webhook_received' AND "distributor_id" = $1
          ORDER BY "created_at" DESC LIMIT 1`,
        [distributorId],
      ),
      this.db.query<unknown[]>(
        `SELECT 1 FROM "integration_event"
          WHERE "integration" = 'mercadopago' AND "kind" = 'credential_rejected'
            AND "distributor_id" = $1 AND "created_at" >= $2 LIMIT 1`,
        [distributorId, haceUnaHora],
      ),
      this.db.query<FilaDeEvento[]>(
        `SELECT ${COLUMNAS_DE_EVENTO}
           FROM "integration_event" e
           LEFT JOIN "distributor" d ON d."distributor_id" = e."distributor_id"
          WHERE e."integration" = 'mercadopago' AND e."distributor_id" = $1
            AND e."kind" = ANY($2)
          ORDER BY e."created_at" DESC LIMIT 10`,
        [distributorId, TIPOS_DE_FALLA],
      ),
      this.db.query<
        Array<{
          integration: Integracion;
          calls: number;
          errors: number;
          rejected: number;
        }>
      >(
        `SELECT "integration", SUM("calls")::int AS calls, SUM("errors" + "timeouts")::int AS errors,
                SUM("rejected")::int AS rejected
           FROM "integration_call_minute"
          WHERE "distributor_key" = $1 AND "bucket" >= $2
          GROUP BY "integration"
          ORDER BY "integration"`,
        [distributorId, hace24h],
      ),
    ]);
    const configurada = cuenta.length > 0;
    return {
      distributorId,
      mercadopago: {
        configured: configurada,
        credentialStatus:
          rechazada.length > 0
            ? 'rejected'
            : configurada
              ? 'ok'
              : 'not_configured',
        verifiedAt: cuenta[0]?.verified_at ?? null,
        lastWebhookAt: webhook[0]?.created_at ?? null,
        lastWebhookOutcome: webhook[0]?.outcome ?? null,
        recentErrors: errores.map(aEvento),
      },
      usage: uso.map(
        (f): CompanyIntegrationUsageDto => ({
          integration: f.integration,
          label: ETIQUETA_DE_INTEGRACION[f.integration],
          calls24h: Number(f.calls),
          errors24h: Number(f.errors),
          rejected24h: Number(f.rejected),
        }),
      ),
    };
  }

  /** El rango pedido: 24 h hasta ahora por omisión; 400 `INVALID_RANGE` si es al revés o pasa de 31 días. */
  private rango(
    q: IntegrationRangeQueryDto,
    ahora: Date,
  ): { desde: Date; hasta: Date } {
    const hasta = q.to ? new Date(q.to) : ahora;
    const desde = q.from
      ? new Date(q.from)
      : new Date(hasta.getTime() - DIA_MS);
    if (
      desde.getTime() >= hasta.getTime() ||
      hasta.getTime() - desde.getTime() > RANGO_MAXIMO_DIAS * DIA_MS
    ) {
      throw conCodigo(
        BadRequestException,
        400,
        `El rango tiene que ser positivo y de hasta ${RANGO_MAXIMO_DIAS} días`,
        CODIGOS_DE_INTEGRACIONES.INVALID_RANGE,
      );
    }
    return { desde, hasta };
  }
}
