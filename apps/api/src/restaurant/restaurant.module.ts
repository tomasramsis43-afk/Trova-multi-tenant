import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { KitchenController } from './kitchen.controller.js';
import { KitchenService } from './kitchen.service.js';
import { MenuController } from './menu.controller.js';
import { MenuService } from './menu.service.js';
import { OrdersController } from './orders.controller.js';
import { OrdersService } from './orders.service.js';
import { ReservationsController } from './reservations.controller.js';
import { PublicMenuController, QrController } from './qr.controller.js';
import { QrService } from './qr.service.js';
import { WebsiteModule } from '../website/website.module.js';
import { SettlementService } from './settlement.service.js';
import { DeliveryController } from './delivery.controller.js';
import { DeliveryService } from './delivery.service.js';
import { SetupController } from './setup.controller.js';
import { SetupService } from './setup.service.js';
import { WasteController } from './waste.controller.js';
import { GiftCardService } from './gift-card.service.js';
import { WasteService } from './waste.service.js';

@Module({
  imports: [AuthModule, InventoryModule, AccountingModule, WebsiteModule],
  controllers: [
    PublicMenuController,
    QrController,
    ReservationsController,
    SetupController,
    MenuController,
    OrdersController,
    KitchenController,
    WasteController,
    DeliveryController,
  ],
  providers: [
    SetupService,
    MenuService,
    OrdersService,
    KitchenService,
    SettlementService,
    WasteService,
    QrService,
    GiftCardService,
    DeliveryService,
    AuthzService,
    PermissionGuard,
  ],
  exports: [SettlementService, GiftCardService],
})
export class RestaurantModule {}
