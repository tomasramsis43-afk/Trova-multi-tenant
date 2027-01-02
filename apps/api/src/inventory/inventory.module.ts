import { StorageLocationsController } from './storage-locations.controller.js';
import { Module } from '@nestjs/common';
import { InventorySettingsService } from './inventory-settings.service.js';
import { ItemsService } from './items.service.js';
import { StockViewsService } from './stock-views.service.js';
import { AccountingModule } from '../accounting/accounting.module.js';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { InventoryController } from './inventory.controller.js';
import { ItemStylesController } from './item-styles.controller.js';
import { StockAdjustmentsController } from './stock-adjustments.controller.js';
import { StockCountsController } from './stock-counts.controller.js';
import { StockCountService } from './stock-count.service.js';
import { StockAdjustmentService } from './stock-adjustment.service.js';
import { StockTransferService } from './stock-transfer.service.js';
import { StockTransfersController } from './stock-transfers.controller.js';
import { StockService } from './stock.service.js';

@Module({
  imports: [AuthModule, AccountingModule, ApprovalsModule],
  controllers: [
    StorageLocationsController,
    InventoryController,
    ItemStylesController,
    StockAdjustmentsController,
    StockCountsController,
    StockTransfersController,
  ],
  providers: [
    InventorySettingsService,
    ItemsService,
    StockViewsService,
    StockService,
    StockAdjustmentService,
    StockCountService,
    StockTransferService,
    AuthzService,
    PermissionGuard,
  ],
  exports: [StockService, StockAdjustmentService, StockTransferService, StockCountService],
})
export class InventoryModule {}
