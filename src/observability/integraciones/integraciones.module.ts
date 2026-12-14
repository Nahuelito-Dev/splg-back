import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { IntegracionObservada } from './integracion-observada';
import { IntegrationCallMinute } from './entities/integration-call-minute.entity';
import { IntegrationEvent } from './entities/integration-event.entity';

/**
 * `IntegracionObservada` es global: la usan los adaptadores de Mercado Pago,
 * Firebase, S3, OSRM, Resend y el lector, que viven en módulos distintos.
 */
@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([IntegrationCallMinute, IntegrationEvent]),
  ],
  providers: [IntegracionObservada],
  exports: [IntegracionObservada],
})
export class IntegracionesModule {}
