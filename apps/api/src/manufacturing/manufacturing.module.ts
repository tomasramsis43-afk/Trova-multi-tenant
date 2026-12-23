import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { ManufacturingOrderService } from './order.service.js';
import { OrdersController } from './orders.controller.js';
import { PlanningService } from './planning.service.js';
import { RecipesController } from './recipes.controller.js';
import { RecipesService } from './recipes.service.js';
import { MfgSettingsController } from './settings.controller.js';
import { MfgSettingsService } from './settings.service.js';

@Module({
  imports: [AuthModule, AccountingModule, InventoryModule],
  controllers: [RecipesController, OrdersController, MfgSettingsController],
  providers: [
    RecipesService,
    PlanningService,
    ManufacturingOrderService,
    MfgSettingsService,
    AuthzService,
    PermissionGuard,
  ],
})
export class ManufacturingModule {}
