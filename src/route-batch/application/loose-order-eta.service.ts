import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { errorMessage } from '../../common/errors/error-message';
import { ConfigurableProcess } from '../../distributor/entities/module-config.entity';
import { ProcessConfigService } from '../../distributor/process-config.service';
import {
  EntradaDeEstimacion,
  EstimacionDelPedido,
  EstimadorDelPedidoSuelto,
  RegistroDeEstimadores,
} from '../../gateways/estimacion-del-pedido-suelto';
import { RedisService } from '../../redis/redis.service';
import { computeSchedule } from '../domain/eta';
import {
  UltimoRecalculo,
  tocaRecalcular,
} from '../domain/route-sheet-execution';
import { RouteSheetCalculator } from './route-sheet-calculator.service';
import { RouteSheetDataService } from './route-sheet-data.service';
import { RouteSheetWriter } from './route-sheet-writer.service';

const TTL_S = 3 * 60 * 60;
const UN_DIA_MS = 24 * 3600_000;
/** Cuánto se recuerdan los parámetros de la distribuidora y si un pedido va en una hoja. */
const TTL_PARAMETROS_MS = 60_000;
const TTL_PERTENENCIA_MS = 15_000;

const claveDelPedido = (orderId: string) => `order:eta:loose:${orderId}`;

interface Guardada extends UltimoRecalculo, EstimacionDelPedido {}

/**
 * Hora estimada y kilómetros que faltan del pedido suelto (despacho
 * individual, M1) que el chofer lleva fuera de una hoja: sale del mismo
 * cálculo que las paradas de la hoja (matriz con el factor de tránsito y
 * `computeSchedule` desde la posición del chofer) y del mismo ritmo de
 * recálculo (`etaRecalcMinSeconds` / `etaRecalcMinMeters`). Un pedido que está
 * en una hoja no se estima acá: su hora la lleva la hoja.
 */
@Injectable()
export class LooseOrderEtaService
  implements EstimadorDelPedidoSuelto, OnModuleInit
{
  private readonly logger = new Logger(LooseOrderEtaService.name);
  /** Un recálculo a la vez por pedido: dos GPS seguidos no duplican la llamada a la matriz. */
  private readonly enVuelo = new Map<string, Promise<void>>();
  private readonly ritmos = new Map<
    string,
    { valor: { minSeconds: number; minMeters: number }; venceMs: number }
  >();
  private readonly ruteos = new Map<
    string,
    {
      valor: Awaited<ReturnType<RouteSheetWriter['parametros']>>;
      venceMs: number;
    }
  >();
  private readonly enHoja = new Map<
    string,
    { valor: boolean; venceMs: number }
  >();

  constructor(
    private readonly dataSource: DataSource,
    private readonly data: RouteSheetDataService,
    private readonly calc: RouteSheetCalculator,
    private readonly writer: RouteSheetWriter,
    private readonly processConfig: ProcessConfigService,
    private readonly redis: RedisService,
    private readonly registro: RegistroDeEstimadores,
  ) {}

  onModuleInit(): void {
    this.registro.registrar(this);
  }

  /**
   * Devuelve YA la última estimación guardada del pedido (o `null`). Si toca
   * recalcular (§8.2: tiempo o metros), lo hace en segundo plano, con una sola
   * corrida por pedido a la vez, y al terminar avisa por `alActualizar`. Un
   * pedido que va en una hoja no se estima (se mira antes que la caché).
   */
  async estimar(
    entrada: EntradaDeEstimacion,
    alActualizar: (estimacion: EstimacionDelPedido) => void,
    nowMs: number = Date.now(),
  ): Promise<EstimacionDelPedido | null> {
    const { orderId, distributorId, lat, lng } = entrada;
    if (await this.estaEnUnaHoja(orderId, nowMs)) return null;
    const guardada = await this.guardada(orderId);
    const { minSeconds, minMeters } = await this.ritmo(distributorId, nowMs);
    const toca =
      !guardada ||
      tocaRecalcular(guardada, { lat, lng }, nowMs, minSeconds, minMeters);
    if (toca && !this.enVuelo.has(orderId)) {
      const corrida = this.recalcular(entrada, nowMs)
        .then((nueva) => {
          if (nueva) alActualizar(nueva);
        })
        .catch((error) =>
          this.logger.warn(
            `Pedido ${orderId}: no se recalculó la llegada: ${errorMessage(error)}`,
          ),
        )
        .finally(() => this.enVuelo.delete(orderId));
      this.enVuelo.set(orderId, corrida);
    }
    return guardada
      ? { etaAt: guardada.etaAt, remainingKm: guardada.remainingKm }
      : null;
  }

  private async recalcular(
    { orderId, distributorId, lat, lng }: EntradaDeEstimacion,
    nowMs: number,
  ): Promise<EstimacionDelPedido | null> {
    const [pedido] = await this.data.pedidos(distributorId, [orderId]);
    if (!pedido || pedido.lat === null || pedido.lng === null) return null;

    // Sin franja (pedido inmediato) no hay hora de apertura que esperar.
    const escenario = await this.calc.escenario(
      [
        {
          ...pedido,
          slotStartMs: pedido.slotStartMs ?? nowMs,
          slotEndMs: pedido.slotEndMs ?? nowMs + UN_DIA_MS,
        },
      ],
      { warehouseId: null, lat, lng },
      nowMs,
      await this.ruteo(distributorId, nowMs),
    );
    const parada = computeSchedule(escenario.stops, escenario.schedule)
      .stops[0];
    if (!parada) return null;
    const estimacion: EstimacionDelPedido = {
      etaAt: new Date(parada.etaMs).toISOString(),
      remainingKm: Math.round(parada.legKm * 100) / 100,
    };
    await this.guardar(orderId, { atMs: nowMs, lat, lng, ...estimacion });
    return estimacion;
  }

  /** Mínimos de tiempo y de metros entre recálculos, de la distribuidora (TTL corto: no va a la base en cada GPS). */
  private async ritmo(
    distributorId: string,
    nowMs: number,
  ): Promise<{ minSeconds: number; minMeters: number }> {
    const hit = this.ritmos.get(distributorId);
    if (hit && hit.venceMs > nowMs) return hit.valor;
    const v = await this.processConfig.obtener(
      distributorId,
      ConfigurableProcess.ROUTE_PLANNING,
    );
    const valor = {
      minSeconds: v.etaRecalcMinSeconds,
      minMeters: v.etaRecalcMinMeters,
    };
    this.ritmos.set(distributorId, {
      valor,
      venceMs: nowMs + TTL_PARAMETROS_MS,
    });
    return valor;
  }

  /** Parámetros de ruteo (tránsito, atención) de la distribuidora, con el mismo TTL corto. */
  private async ruteo(
    distributorId: string,
    nowMs: number,
  ): Promise<Awaited<ReturnType<RouteSheetWriter['parametros']>>> {
    const hit = this.ruteos.get(distributorId);
    if (hit && hit.venceMs > nowMs) return hit.valor;
    const valor = await this.writer.parametros(distributorId);
    this.ruteos.set(distributorId, {
      valor,
      venceMs: nowMs + TTL_PARAMETROS_MS,
    });
    return valor;
  }

  /** ¿Va en una hoja confirmada o en curso? La respuesta se recuerda unos segundos por pedido. */
  private async estaEnUnaHoja(
    orderId: string,
    nowMs: number,
  ): Promise<boolean> {
    const hit = this.enHoja.get(orderId);
    if (hit && hit.venceMs > nowMs) return hit.valor;
    const filas: unknown[] = await this.dataSource.query(
      `SELECT 1 FROM "route_batch_stop" s
         JOIN "route_batch" b ON b."batch_id" = s."batch_id"
        WHERE s."order_id" = $1 AND s."active" AND b."kind" = 'planned'
          AND b."status" IN ('confirmed', 'assigned')
        LIMIT 1`,
      [orderId],
    );
    const valor = filas.length > 0;
    this.enHoja.set(orderId, { valor, venceMs: nowMs + TTL_PERTENENCIA_MS });
    return valor;
  }

  private async guardada(orderId: string): Promise<Guardada | null> {
    try {
      const v = await this.redis.get(claveDelPedido(orderId));
      return v ? (JSON.parse(v) as Guardada) : null;
    } catch (error) {
      this.logger.warn(`Sin caché de la estimación: ${errorMessage(error)}`);
      return null;
    }
  }

  private async guardar(orderId: string, g: Guardada): Promise<void> {
    await this.redis
      .setex(claveDelPedido(orderId), TTL_S, JSON.stringify(g))
      .catch(() => undefined);
  }
}
