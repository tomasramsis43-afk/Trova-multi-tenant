import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AccessController } from '../authz/access.controller.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { PlansController, SubscriptionController } from '../billing/subscription.controller.js';
import { CompanyController } from '../companies/company.controller.js';
import { ExportController } from '../companies/export.controller.js';
import { MembersController } from './members.controller.js';
import { StaffAccountsController } from './staff-accounts.controller.js';
import { SupportAccessController } from './support-access.controller.js';

@Module({
  imports: [AuthModule],
  controllers: [
    AccessController,
    MembersController,
    StaffAccountsController,
    CompanyController,
    ExportController,
    SubscriptionController,
    PlansController,
    SupportAccessController,
  ],
  providers: [AuthzService, PermissionGuard],
})
export class MembersModule {}
