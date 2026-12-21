import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { InventoryController } from './inventory.controller.js';
import { StockService } from './stock.service.js';

@Module({
  imports: [AuthModule],
  controllers: [InventoryController],
  providers: [StockService, AuthzService, PermissionGuard],
  exports: [StockService],
})
export class InventoryModule {}
