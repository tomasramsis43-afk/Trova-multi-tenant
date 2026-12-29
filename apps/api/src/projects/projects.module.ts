import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { PurchasesModule } from '../purchases/purchases.module.js';
import { SalesModule } from '../sales/sales.module.js';
import { SubcontractService } from './subcontract.service.js';
import { SubcontractsController } from './subcontracts.controller.js';
import { BillingController } from './billing.controller.js';
import { BillingService } from './billing.service.js';
import { ProjectsController } from './projects.controller.js';
import { ProjectsService } from './projects.service.js';
import { TasksController } from './tasks.controller.js';
import { TasksService } from './tasks.service.js';
import { TimeController } from './time.controller.js';
import { TimeService } from './time.service.js';

@Module({
  imports: [AuthModule, SalesModule, PurchasesModule],
  // Order matters: `projects/time` must be matched before `projects/:id`.
  controllers: [
    TasksController,
    TimeController,
    BillingController,
    SubcontractsController,
    ProjectsController,
  ],
  providers: [
    BillingService,
    ProjectsService,
    SubcontractService,
    TasksService,
    TimeService,
    AuthzService,
    PermissionGuard,
  ],
})
export class ProjectsModule {}
