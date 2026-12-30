import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { SalesModule } from '../sales/sales.module.js';
import { MaintBillingService } from './billing.service.js';
import { ContractsController } from './contracts.controller.js';
import { ContractsService } from './contracts.service.js';
import { EquipmentController } from './equipment.controller.js';
import { EquipmentService } from './equipment.service.js';
import { MaintOrdersController } from './orders.controller.js';
import { OrdersService } from './orders.service.js';
import { PartsService } from './parts.service.js';
import { MetersService } from './meters.service.js';
import { PlansService } from './plans.service.js';
import { ReceiveService } from './receive.service.js';
import { MaintQuotesService } from './quotes.service.js';
import { VisitsService } from './visits.service.js';
import { MaintenanceScheduler } from './scheduler.js';
import { MaintSettingsController } from './settings.controller.js';
import { MaintSettingsService } from './settings.service.js';

@Module({
  imports: [AuthModule, AccountingModule, InventoryModule, SalesModule],
  controllers: [
    ContractsController,
    EquipmentController,
    MaintOrdersController,
    MaintSettingsController,
  ],
  providers: [
    EquipmentService,
    PlansService,
    MetersService,
    ContractsService,
    VisitsService,
    MaintQuotesService,
    OrdersService,
    PartsService,
    ReceiveService,
    MaintBillingService,
    MaintSettingsService,
    MaintenanceScheduler,
    AuthzService,
    PermissionGuard,
  ],
})
export class MaintenanceModule {}
