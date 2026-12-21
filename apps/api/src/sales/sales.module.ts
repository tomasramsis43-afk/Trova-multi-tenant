import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module.js';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { SalesMasterController } from './sales-master.controller.js';

@Module({
  imports: [AuthModule, AccountingModule, ApprovalsModule, InventoryModule],
  controllers: [SalesMasterController],
  providers: [AuthzService, PermissionGuard],
})
export class SalesModule {}
