import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { EmailService } from './email.service';
import { EmailController } from './email.controller';
import { UsersModule } from '../users/users.module';
import { RedisModule } from '../redis/redis.module';
import { EmailSenderPort } from './ports/email-sender.port';
import { EmailOutboxAdapter } from './infrastructure/email-outbox.adapter';
import { ResendEmailTransport } from './infrastructure/resend-email.transport';
import { EmailTransportPort } from './ports/email-transport.port';
import { EmailOutboxController } from './outbox/email-outbox.controller';
import { EmailOutboxService } from './outbox/email-outbox.service';
import { EmailOutboxWorker } from './outbox/email-outbox.worker';
import { EmailOutbox } from './outbox/entities/email-outbox.entity';
import { NotificationLog } from '../notification-log/entities/notification-log.entity';
import { EmailTemplateProvider } from './email-template.provider';
import { EnlacesDeLaApp } from './enlaces-de-la-app';
import { BienvenidaListener } from './bienvenida.listener';
import { VerificacionDeCorreoListener } from './verificacion-de-correo.listener';
import { MarcasDeCorreo } from './marcas-de-correo.service';

@Module({
  imports: [
    ConfigModule,
    UsersModule,
    RedisModule, // rate-limit + cache de links de reset (ver EmailService)
    TypeOrmModule.forFeature([EmailOutbox, NotificationLog]),
  ],
  controllers: [EmailController, EmailOutboxController],
  providers: [
    EmailService,
    EmailTemplateProvider,
    EnlacesDeLaApp,
    BienvenidaListener,
    VerificacionDeCorreoListener,
    MarcasDeCorreo,
    EmailOutboxService,
    EmailOutboxWorker,
    // Los llamadores encolan (`EmailOutboxAdapter`); el envío real es del trabajador.
    { provide: EmailSenderPort, useClass: EmailOutboxAdapter },
    { provide: EmailTransportPort, useClass: ResendEmailTransport },
  ],
  // EmailSenderPort también se exporta: lo usa `fleet` para el aviso de
  // vencimientos a los admins (FleetAlertsCronService), sin pasar por los
  // flujos transaccionales de EmailService (reset, bienvenida).
  // MarcasDeCorreo: el nombre de la distribuidora para los correos operativos.
  exports: [EmailService, EmailSenderPort, EnlacesDeLaApp, MarcasDeCorreo],
})
export class EmailModule {}
