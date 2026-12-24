import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { KitchenController } from './kitchen.controller.js';
import { KitchenService } from './kitchen.service.js';
import { MenuController } from './menu.controller.js';
import { MenuService } from './menu.service.js';
import { OrdersController } from './orders.controller.js';
import { OrdersService } from './orders.service.js';
import { ReservationsController } from './reservations.controller.js';
import { SettlementService } from './settlement.service.js';
import { SetupController } from './setup.controller.js';
import { SetupService } from './setup.service.js';

@Module({
  imports: [AuthModule],
  controllers: [
    ReservationsController,
    SetupController,
    MenuController,
    OrdersController,
    KitchenController,
  ],
  providers: [
    SetupService,
    MenuService,
    OrdersService,
    KitchenService,
    SettlementService,
    AuthzService,
    PermissionGuard,
  ],
  exports: [SettlementService],
})
export class RestaurantModule {}
