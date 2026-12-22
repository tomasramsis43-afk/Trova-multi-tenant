import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { SalesModule } from '../sales/sales.module.js';
import { WebsiteModule } from '../website/website.module.js';
import { ShopOrdersController } from './orders.controller.js';
import { ShopOrdersService } from './orders.service.js';
import { ProductsController } from './products.controller.js';
import { ProductsService } from './products.service.js';
import { PublicShopController } from './public-shop.controller.js';
import { ShopSettingsController } from './settings.controller.js';
import { ShopSettingsService } from './settings.service.js';

@Module({
  imports: [AuthModule, SalesModule, WebsiteModule],
  controllers: [
    ShopSettingsController,
    ProductsController,
    ShopOrdersController,
    PublicShopController,
  ],
  providers: [
    ShopSettingsService,
    ProductsService,
    ShopOrdersService,
    AuthzService,
    PermissionGuard,
  ],
})
export class ShopModule {}
