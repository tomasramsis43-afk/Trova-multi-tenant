import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { BookingModule } from '../booking/booking.module.js';
import { AppointmentsService } from './appointments.service.js';
import { ClinicController } from './clinic.controller.js';
import { PatientsService } from './patients.service.js';
import { ClinicSetupService } from './setup.service.js';

@Module({
  imports: [AuthModule, BookingModule],
  controllers: [ClinicController],
  providers: [
    ClinicSetupService,
    PatientsService,
    AppointmentsService,
    AuthzService,
    PermissionGuard,
  ],
})
export class ClinicModule {}
