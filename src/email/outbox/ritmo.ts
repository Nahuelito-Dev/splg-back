/**
 * Mantiene el ritmo de envío por debajo del tope del proveedor: entre un envío
 * y el siguiente pasa, como mínimo, `1000 / porSegundo` milisegundos.
 *
 * El tope del proveedor es de la cuenta, no de cada proceso: con `reservar`
 * (un turno compartido entre instancias, p. ej. `SET NX PX` en Redis) N
 * instancias juntas respetan el mismo tope. Si el turno compartido no está
 * disponible (Redis caído) se sigue con el ritmo local, que es lo que había.
 */
/** Cuánto se espera a Redis por el turno compartido antes de seguir con el ritmo local. */
export const PLAZO_DEL_TURNO_MS = 1000;

export class RitmoDeEnvio {
  private ultimo = 0;
  private readonly intervaloMs: number;

  constructor(
    porSegundo: number,
    private readonly reloj: () => number = Date.now,
    private readonly dormir: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolver) => setTimeout(resolver, ms)),
    /** Intenta reservar el turno global por `ms`; `false` si otra instancia lo tiene. */
    private readonly reservar?: (ms: number) => Promise<boolean>,
  ) {
    this.intervaloMs = porSegundo > 0 ? 1000 / porSegundo : 0;
  }

  get intervalo(): number {
    return this.intervaloMs;
  }

  /** Espera lo que falte para el próximo envío y deja anotado que sale ahora. */
  async esperarTurno(): Promise<void> {
    const falta = this.ultimo + this.intervaloMs - this.reloj();
    if (falta > 0) await this.dormir(falta);
    if (this.reservar && this.intervaloMs > 0) {
      const espera = Math.max(10, Math.min(this.intervaloMs / 4, 250));
      for (;;) {
        let libre = true;
        try {
          libre = await this.conPlazo(
            this.reservar(Math.ceil(this.intervaloMs)),
          );
        } catch {
          break;
        }
        if (libre) break;
        await this.dormir(espera);
      }
    }
    this.ultimo = this.reloj();
  }

  /** Un Redis que no contesta no frena la cola: pasado el plazo se sigue con el ritmo local. */
  private conPlazo(reserva: Promise<boolean>): Promise<boolean> {
    let temporizador: ReturnType<typeof setTimeout> | undefined;
    const vencida = new Promise<never>((_, rechazar) => {
      temporizador = setTimeout(
        () => rechazar(new Error('El turno compartido no respondió a tiempo')),
        PLAZO_DEL_TURNO_MS,
      );
    });
    return Promise.race([reserva, vencida]).finally(() =>
      clearTimeout(temporizador),
    );
  }
}
