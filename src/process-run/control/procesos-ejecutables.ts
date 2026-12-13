import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { DiscoveryService, MetadataScanner } from '@nestjs/core';
import { ProcessName } from '../domain/process-catalog';
import { PROCESO_REGISTRADO } from '../process-run.recorder';

/**
 * El registro de los procesos que se pueden ejecutar (DISENO-OBSERVABILIDAD
 * §4.1): por cada proceso, el método que corre su `@Cron`. Se arma solo al
 * arrancar, buscando los métodos con `@ConRegistro` en los servicios de la
 * app; así una corrida manual pasa por el mismo método que la del cron (su
 * cerrojo, su registro y sus reglas) y ningún servicio tiene que anotarse.
 */
@Injectable()
export class ProcesosEjecutables implements OnApplicationBootstrap {
  private readonly logger = new Logger(ProcesosEjecutables.name);
  private readonly metodos = new Map<ProcessName, () => Promise<unknown>>();

  constructor(
    private readonly discovery: DiscoveryService,
    private readonly scanner: MetadataScanner,
  ) {}

  onApplicationBootstrap(): void {
    for (const wrapper of this.discovery.getProviders()) {
      const instancia = wrapper.instance as Record<string, unknown> | null;
      if (!instancia || typeof instancia !== 'object') continue;
      const prototipo = Object.getPrototypeOf(instancia) as object | null;
      if (!prototipo) continue;
      for (const nombre of this.scanner.getAllMethodNames(prototipo)) {
        const metodo = instancia[nombre];
        if (typeof metodo !== 'function') continue;
        const proceso = Reflect.getMetadata(PROCESO_REGISTRADO, metodo) as
          | ProcessName
          | undefined;
        if (!proceso) continue;
        this.registrar(proceso, () =>
          Promise.resolve((metodo as () => unknown).call(instancia)),
        );
      }
    }
    this.logger.log(`${this.metodos.size} procesos ejecutables registrados`);
  }

  registrar(proceso: ProcessName, correr: () => Promise<unknown>): void {
    this.metodos.set(proceso, correr);
  }

  de(proceso: ProcessName): (() => Promise<unknown>) | null {
    return this.metodos.get(proceso) ?? null;
  }
}
