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
import { IdentidadDeSesionService } from './identidad/identidad-de-sesion.service';

@Module({
  imports: [
    ConfigModule,
    UsersModule,
    AdminModule,
    AuditModule,
    TypeOrmModule.forFeature([UserSession]),
  ],
  controllers: [AuthController, AuthV3Controller],
  providers: [AuthService, IdentidadDeSesionService, SesionesService],
  exports: [AuthService, IdentidadDeSesionService],
})
export class AuthModule {}
