import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { BookingModule } from '../booking/booking.module.js';
import { SalesModule } from '../sales/sales.module.js';
import { AppointmentsService } from './appointments.service.js';
import { ClinicBillingService } from './billing.service.js';
import { InsuranceService } from './insurance.service.js';
import { InpatientService } from './inpatient.service.js';
import { LabService } from './lab.service.js';
import { ClinicController } from './clinic.controller.js';
import { PatientsService } from './patients.service.js';
import { ClinicSetupService } from './setup.service.js';
import { VisitsService } from './visits.service.js';

@Module({
  imports: [AuthModule, BookingModule, SalesModule],
  controllers: [ClinicController],
  providers: [
    ClinicSetupService,
    PatientsService,
    AppointmentsService,
    VisitsService,
    ClinicBillingService,
    InsuranceService,
    LabService,
    InpatientService,
    AuthzService,
    PermissionGuard,
  ],
})
export class ClinicModule {}
