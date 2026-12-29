import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module.js';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { GoodsReceiptService } from './goods-receipt.service.js';
import { GoodsReceiptsController } from './goods-receipts.controller.js';
import { PaymentService } from './payment.service.js';
import { PaymentsController } from './payments.controller.js';
import { PurchaseInvoiceService } from './purchase-invoice.service.js';
import { PurchaseInvoicesController } from './purchase-invoices.controller.js';
import { PurchaseOrderService } from './purchase-order.service.js';
import { PurchaseOrdersController } from './purchase-orders.controller.js';
import { PurchaseRequestService } from './purchase-request.service.js';
import { PurchaseRequestsController } from './purchase-requests.controller.js';
import { PurchaseReturnService } from './purchase-return.service.js';
import { PurchaseReturnsController } from './purchase-returns.controller.js';
import { PurchaseSettingsController } from './purchase-settings.controller.js';
import { SuppliersController } from './suppliers.controller.js';

@Module({
  imports: [AuthModule, AccountingModule, ApprovalsModule, InventoryModule],
  controllers: [
    PurchaseRequestsController,
    PurchaseOrdersController,
    GoodsReceiptsController,
    PurchaseReturnsController,
    SuppliersController,
    PurchaseInvoicesController,
    PurchaseSettingsController,
    PaymentsController,
  ],
  // What a project's subcontracts are billed and paid through.
  exports: [PurchaseInvoiceService, PurchaseReturnService, PaymentService],
  providers: [
    PurchaseRequestService,
    PurchaseOrderService,
    GoodsReceiptService,
    PurchaseReturnService,
    PaymentService,
    PurchaseInvoiceService,
    AuthzService,
    PermissionGuard,
  ],
})
export class PurchasesModule {}
