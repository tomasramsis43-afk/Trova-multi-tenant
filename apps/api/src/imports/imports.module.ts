import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { CrmModule } from '../crm/crm.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { ImportService } from './import.service.js';
import { ImportsController } from './imports.controller.js';

@Module({
  imports: [AuthModule, AccountingModule, InventoryModule, CrmModule],
  controllers: [ImportsController],
  providers: [ImportService, AuthzService, PermissionGuard],
})
export class ImportsModule {}
