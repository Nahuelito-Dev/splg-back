/**
 * La plataforma suspendió una empresa (`CompanyStatusService`, ya confirmada la
 * transacción): las conexiones de tiempo real de su personal se cortan en el
 * momento. Lo escucha `SocketSesionesService`.
 */
export const EVENTO_EMPRESA_SUSPENDIDA = 'empresa.suspendida';

export class EmpresaSuspendidaEvent {
  constructor(readonly distributorId: string) {}
}
