import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdminNotificationsModule } from '../admin-notifications/admin-notifications.module';
import { EmailModule } from '../email/email.module';
import { GatewaysModule } from '../gateways/gateways.module';
import { UsersModule } from '../users/users.module';
import { LeadCommandsService } from './application/lead-commands.service';
import { LeadExportService } from './application/lead-export.service';
import { LeadIntakeService } from './application/lead-intake.service';
import { LeadNoticesService } from './application/lead-notices.service';
import { LeadQueriesService } from './application/lead-queries.service';
import { LeadReminderCron } from './application/lead-reminder.cron';
import { LeadEvent } from './entities/lead-event.entity';
import { LeadIngest } from './entities/lead-ingest.entity';
import { Lead } from './entities/lead.entity';
import { LeadPlatformController } from './presentation/lead-platform.controller';
import { LeadPublicController } from './presentation/lead-public.controller';

/**
 * Los leads de OrixTech: distribuidoras interesadas en SPLG (formulario de la
 * landing, WhatsApp o carga manual), con su estado, su historial y los avisos
 * al equipo. Son datos de la plataforma, no de una distribuidora.
 * `ProcessRunModule`, `RedisModule` y el emisor de eventos son globales.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([Lead, LeadEvent, LeadIngest]),
    EmailModule,
    UsersModule,
    AdminNotificationsModule,
    GatewaysModule,
  ],
  controllers: [LeadPlatformController, LeadPublicController],
  providers: [
    LeadCommandsService,
    LeadQueriesService,
    LeadExportService,
    LeadIntakeService,
    LeadNoticesService,
    LeadReminderCron,
  ],
  exports: [LeadCommandsService],
})
export class LeadModule {}
