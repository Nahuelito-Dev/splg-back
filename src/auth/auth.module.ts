import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { UsersModule } from '../users/users.module';
import { AdminModule } from '../admin/admin.module';
import { AuditModule } from '../audit/audit.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthV3Controller } from './sesion/auth-v3.controller';
import { UserSession } from './sesion/entities/user-session.entity';
import { SesionesService } from './sesion/sesiones.service';
import { IngresosFallidosService } from './sesion/ingresos-fallidos.service';
import { SesionesVencidasCron } from './sesion/sesiones-vencidas.cron';
import { IdentidadDeSesionService } from './identidad/identidad-de-sesion.service';
import { ControlDeSesionService } from './sesion/control-de-sesion.service';

@Module({
  imports: [
    ConfigModule,
    UsersModule,
    AdminModule,
    AuditModule,
    TypeOrmModule.forFeature([UserSession]),
  ],
  controllers: [AuthController, AuthV3Controller],
  providers: [
    AuthService,
    IdentidadDeSesionService,
    SesionesService,
    IngresosFallidosService,
    SesionesVencidasCron,
    ControlDeSesionService,
  ],
  // `ControlDeSesionService` lo usan el `AuthGuard` global (AppModule) y el
  // handshake de los sockets (GatewaysModule).
  exports: [
    AuthService,
    IdentidadDeSesionService,
    IngresosFallidosService,
    ControlDeSesionService,
  ],
})
export class AuthModule {}
