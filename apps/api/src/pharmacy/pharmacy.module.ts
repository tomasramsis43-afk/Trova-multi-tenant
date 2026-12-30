import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { InsuranceService } from '../clinic/insurance.service.js';
import { SalesModule } from '../sales/sales.module.js';
import { DispenseService } from './dispense.service.js';
import { PatientsController } from './patients.controller.js';
import { PharmacyController } from './pharmacy.controller.js';
import { PrescriptionsController } from './prescriptions.controller.js';
import { PrescriptionsService } from './prescriptions.service.js';
import { RegisterService } from './register.service.js';

@Module({
  imports: [AuthModule, SalesModule],
  controllers: [PharmacyController, PrescriptionsController, PatientsController],
  providers: [
    InsuranceService,
    DispenseService,
    PrescriptionsService,
    RegisterService,
    AuthzService,
    PermissionGuard,
  ],
})
export class PharmacyModule {}
