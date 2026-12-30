import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { AccountingModule } from '../accounting/accounting.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { BookingModule } from '../booking/booking.module.js';
import { SalesModule } from '../sales/sales.module.js';
import { WebsiteModule } from '../website/website.module.js';
import { AppointmentsService } from './appointments.service.js';
import { BloodController } from './blood.controller.js';
import { BloodService } from './blood.service.js';
import { SterilizationController } from './sterilization.controller.js';
import { SterilizationService } from './sterilization.service.js';
import { CallsService } from './calls.service.js';
import { FrontController } from './front.controller.js';
import {
  PublicAppointmentsController,
  PublicDisplayController,
} from './public-clinic.controller.js';
import { AppointmentRequestsService } from './requests.service.js';
import { ApprovalsController } from './approvals.controller.js';
import { ApprovalsService } from './approvals.service.js';
import { ClinicBillingService } from './billing.service.js';
import { ConsentsController } from './consents.controller.js';
import { ConsentsService } from './consents.service.js';
import { ContractService } from './contracts.service.js';
import { OperationsController } from './operations.controller.js';
import { OperationsService } from './operations.service.js';
import { InsuranceService } from './insurance.service.js';
import { InpatientService } from './inpatient.service.js';
import { LabService } from './lab.service.js';
import { ClinicController } from './clinic.controller.js';
import { DiagnosesService } from './diagnoses.service.js';
import { MedicalReportsService } from './medical-reports.service.js';
import { RecordsController } from './records.controller.js';
import { EmergencyController } from './emergency.controller.js';
import { EmergencyService } from './emergency.service.js';
import { EquipmentController } from './equipment.controller.js';
import { EquipmentService } from './equipment.service.js';
import { ImmunizationsController } from './immunizations.controller.js';
import { ImmunizationsService } from './immunizations.service.js';
import { QualityController } from './quality.controller.js';
import { QualityService } from './quality.service.js';
import { HandoverController } from './handover.controller.js';
import { HandoverService } from './handover.service.js';
import { ReferralsController } from './referrals.controller.js';
import { ReferralsService } from './referrals.service.js';
import { PatientMergeController } from './patient-merge.controller.js';
import { PatientMergeService } from './patient-merge.service.js';
import { PatientsService } from './patients.service.js';
import { PayoutsController } from './payouts.controller.js';
import { PayoutsService } from './payouts.service.js';
import { ScheduleService } from './schedule.service.js';
import { ClinicSetupService } from './setup.service.js';
import { StayController } from './stay.controller.js';
import { StayService } from './stay.service.js';
import { SuppliesService } from './supplies.service.js';
import { VisitsService } from './visits.service.js';

@Module({
  imports: [
    AuthModule,
    BookingModule,
    SalesModule,
    InventoryModule,
    AccountingModule,
    WebsiteModule,
  ],
  controllers: [
    ClinicController,
    EmergencyController,
    OperationsController,
    StayController,
    RecordsController,
    ApprovalsController,
    PayoutsController,
    ConsentsController,
    ReferralsController,
    HandoverController,
    FrontController,
    PublicAppointmentsController,
    PublicDisplayController,
    EquipmentController,
    QualityController,
    ImmunizationsController,
    BloodController,
    SterilizationController,
    PatientMergeController,
  ],
  providers: [
    ClinicSetupService,
    PatientsService,
    PatientMergeService,
    AppointmentsService,
    ScheduleService,
    VisitsService,
    DiagnosesService,
    MedicalReportsService,
    EmergencyService,
    ClinicBillingService,
    ContractService,
    ApprovalsService,
    InsuranceService,
    LabService,
    InpatientService,
    OperationsService,
    SuppliesService,
    StayService,
    PayoutsService,
    ConsentsService,
    ReferralsService,
    HandoverService,
    CallsService,
    AppointmentRequestsService,
    EquipmentService,
    QualityService,
    ImmunizationsService,
    BloodService,
    SterilizationService,
    AuthzService,
    PermissionGuard,
  ],
})
export class ClinicModule {}
