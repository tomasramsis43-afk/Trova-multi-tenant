import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { InsuranceService } from '../clinic/insurance.service.js';
import { SalesModule } from '../sales/sales.module.js';
import { DispenseService } from './dispense.service.js';
import { PharmacyController } from './pharmacy.controller.js';

@Module({
  imports: [AuthModule, SalesModule],
  controllers: [PharmacyController],
  providers: [InsuranceService, DispenseService, AuthzService, PermissionGuard],
})
export class PharmacyModule {}
