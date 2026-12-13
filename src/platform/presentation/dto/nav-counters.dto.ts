import { ApiProperty } from '@nestjs/swagger';

/** Pendientes que el menú del panel muestra a la plataforma. */
export class PlatformNavCountersDto {
  @ApiProperty({
    type: 'integer',
    example: 2,
    description:
      'Procesos automáticos con alguna alerta (atrasado, fallido o trabado) y sin pausa del proceso entero',
  })
  failingProcesses!: number;

  @ApiProperty({
    type: 'integer',
    example: 1,
    description:
      'Pedidos de soporte en plazo que esperan la aprobación de la empresa',
  })
  supportSessionsPending!: number;

  @ApiProperty({
    type: 'integer',
    example: 3,
    description:
      'Suscripciones en prueba de empresas vigentes que vencen en los próximos 7 días',
  })
  trialsEndingSoon!: number;
}

/** Pendientes que el menú del panel muestra a una empresa. */
export class CompanyNavCountersDto {
  @ApiProperty({
    type: 'integer',
    example: 1,
    description:
      'Pedidos de soporte a la empresa, en plazo, que esperan su aprobación',
  })
  supportRequestsToApprove!: number;
}
