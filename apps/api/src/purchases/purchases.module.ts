import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module.js';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { PaymentService } from './payment.service.js';
import { PaymentsController } from './payments.controller.js';
import { PurchaseInvoiceService } from './purchase-invoice.service.js';
import { PurchaseInvoicesController } from './purchase-invoices.controller.js';
import { PurchaseSettingsController } from './purchase-settings.controller.js';
import { SuppliersController } from './suppliers.controller.js';

@Module({
  imports: [AuthModule, AccountingModule, ApprovalsModule, InventoryModule],
  controllers: [
    SuppliersController,
    PurchaseInvoicesController,
    PurchaseSettingsController,
    PaymentsController,
  ],
  providers: [PaymentService, PurchaseInvoiceService, AuthzService, PermissionGuard],
})
export class PurchasesModule {}
