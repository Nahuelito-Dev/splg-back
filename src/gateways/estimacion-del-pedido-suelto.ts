import { Injectable } from '@nestjs/common';

/** Hora estimada y distancia que le faltan al chofer para llegar al pedido. */
export interface EstimacionDelPedido {
  etaAt: string;
  remainingKm: number;
}

export interface EntradaDeEstimacion {
  orderId: string;
  distributorId: string;
  lat: number;
  lng: number;
}

export interface EstimadorDelPedidoSuelto {
  /**
   * Devuelve YA la última estimación conocida del pedido que el chofer lleva
   * fuera de una hoja de ruta (despacho individual, M1), o `null` si no hay
   * (o el pedido va en una hoja). Si toca recalcular, lo hace en segundo plano
   * y, cuando termina, avisa por `alActualizar`: la posición no espera al
   * cálculo.
   */
  estimar(
    entrada: EntradaDeEstimacion,
    alActualizar: (estimacion: EstimacionDelPedido) => void,
  ): Promise<EstimacionDelPedido | null>;
}

/**
 * Punto de encuentro entre el gateway del chofer y quien sabe estimar (la hoja
 * de ruta): el gateway no conoce la planificación y la planificación no
 * importa el gateway.
 */
@Injectable()
export class RegistroDeEstimadores {
  private estimador: EstimadorDelPedidoSuelto | null = null;

  registrar(estimador: EstimadorDelPedidoSuelto): void {
    this.estimador = estimador;
  }

  async estimar(
    entrada: EntradaDeEstimacion,
    alActualizar: (estimacion: EstimacionDelPedido) => void,
  ): Promise<EstimacionDelPedido | null> {
    return this.estimador
      ? this.estimador.estimar(entrada, alActualizar)
      : null;
  }
}
