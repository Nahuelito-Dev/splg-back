import { Module } from '@nestjs/common';
import { CustomersService } from './customer.service';
import { CustomersController } from './customer.controller';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Customer } from './entities/customer.entity';
import { UsersModule } from '../users/users.module';
import { CustomerDistributor } from './entities/customer-distributor.entity';
import { CustomerVeto } from './entities/customer-veto.entity';
import { CustomerVetoController } from './veto/customer-veto.controller';
import { VetoDeClientesService } from './veto/veto-de-clientes.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Customer, CustomerDistributor, CustomerVeto]),
    UsersModule,
  ],
  controllers: [CustomersController, CustomerVetoController],
  providers: [CustomersService, VetoDeClientesService],
  exports: [CustomersService, VetoDeClientesService],
})
export class CustomersModule {}
