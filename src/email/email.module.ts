import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { EmailService } from './email.service';
import { EmailController } from './email.controller';
import { UsersModule } from '../users/users.module';
import { RedisModule } from '../redis/redis.module';
import { EmailSenderPort } from './ports/email-sender.port';
import { ResendEmailAdapter } from './infrastructure/resend-email.adapter';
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
  ],
  controllers: [EmailController],
  providers: [
    EmailService,
    EmailTemplateProvider,
    EnlacesDeLaApp,
    BienvenidaListener,
    VerificacionDeCorreoListener,
    MarcasDeCorreo,
    { provide: EmailSenderPort, useClass: ResendEmailAdapter },
  ],
  // EmailSenderPort también se exporta: lo usa `fleet` para el aviso de
  // vencimientos a los admins (FleetAlertsCronService), sin pasar por los
  // flujos transaccionales de EmailService (reset, bienvenida).
  // MarcasDeCorreo: el nombre de la distribuidora para los correos operativos.
  exports: [EmailService, EmailSenderPort, EnlacesDeLaApp, MarcasDeCorreo],
})
export class EmailModule {}
