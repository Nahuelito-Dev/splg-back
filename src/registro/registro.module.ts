import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConsentimientoService } from './consentimiento/consentimiento.service';
import { UserConsent } from './entities/user-consent.entity';
import { RegistroController } from './registro.controller';
import { EmployeeAccountController } from './employee-account.controller';
import { GrantEmployeeAccountUseCase } from './grant-employee-account.use-case';
import { RegistroV3Controller } from './registro-v3.controller';
import { RegistroService } from './registro.service';
import { UsersModule } from '../users/users.module';
import { RoleModule } from '../role/role.module';
import { CustomersModule } from '../customer/customer.module';
import { DeliveryModule } from '../delivery/delivery.module';
import { AdminModule } from '../admin/admin.module';
import { EmployeeModule } from '../employee/employee.module';
import { RepurchaseModule } from '../repurchase/repurchase.module';
import { DistributorModule } from '../distributor/distributor.module';
import { EmailModule } from '../email/email.module';

/**
 * El alta de usuarios y el alta de cuenta de un empleado. Depende de los dueños de cada tabla (usuario y los
 * tres perfiles) y nadie depende de él: por eso no arma ciclos.
 */
@Module({
  imports: [
    ConfigModule,
    TypeOrmModule.forFeature([UserConsent]),
    UsersModule,
    RoleModule,
    CustomersModule,
    DeliveryModule,
    AdminModule,
    DistributorModule,
    EmailModule,
    EmployeeModule,
    RepurchaseModule, // CU-143: consumo declarado al registrarse
  ],
  controllers: [
    RegistroController,
    RegistroV3Controller,
    EmployeeAccountController,
  ],
  providers: [
    RegistroService,
    GrantEmployeeAccountUseCase,
    ConsentimientoService,
  ],
  exports: [RegistroService],
})
export class RegistroModule {}
