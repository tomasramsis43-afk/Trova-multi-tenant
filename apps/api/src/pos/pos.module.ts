import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module.js';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { RestaurantModule } from '../restaurant/restaurant.module.js';
import { SalesModule } from '../sales/sales.module.js';
import { GiftCardController } from '../restaurant/gift-card.controller.js';
import { PosController } from './pos.controller.js';
import { PosSettingsController } from './pos-settings.controller.js';
import { PosService } from './pos.service.js';

@Module({
  imports: [ApprovalsModule, AuthModule, AccountingModule, SalesModule, RestaurantModule],
  controllers: [PosController, PosSettingsController, GiftCardController],
  providers: [PosService, AuthzService, PermissionGuard],
})
export class PosModule {}
