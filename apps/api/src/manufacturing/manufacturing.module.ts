import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { PurchasesModule } from '../purchases/purchases.module.js';
import { ManufacturingOrderService } from './order.service.js';
import { OrdersController } from './orders.controller.js';
import { PlanningService } from './planning.service.js';
import { QualityController } from './quality.controller.js';
import { QualityService } from './quality.service.js';
import { RecipesController } from './recipes.controller.js';
import { StandardCostController } from './standard.controller.js';
import { StandardCostService } from './standard.service.js';
import { ShopFloorController } from './shop-floor.controller.js';
import { ShopFloorService } from './shop-floor.service.js';
import { ScheduleService } from './schedule.service.js';
import { RecipesService } from './recipes.service.js';
import { MfgSettingsController } from './settings.controller.js';
import { MfgSettingsService } from './settings.service.js';
import { SubcontractService } from './subcontract.service.js';

@Module({
  imports: [AuthModule, AccountingModule, InventoryModule, PurchasesModule],
  controllers: [
    RecipesController,
    StandardCostController,
    ShopFloorController,
    OrdersController,
    MfgSettingsController,
    QualityController,
  ],
  providers: [
    RecipesService,
    PlanningService,
    ManufacturingOrderService,
    MfgSettingsService,
    QualityService,
    SubcontractService,
    ScheduleService,
    ShopFloorService,
    StandardCostService,
    AuthzService,
    PermissionGuard,
  ],
})
export class ManufacturingModule {}
