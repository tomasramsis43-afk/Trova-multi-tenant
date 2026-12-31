import { CommissionsController } from './commissions.controller.js';
import { CommissionsService } from './commissions.service.js';
import { InstallmentSalesController } from './installment-sales.controller.js';
import { InstallmentSalesService } from './installment-sales.service.js';
import { InvoiceCorrectionService } from './invoice-correction.service.js';
import { OffersController } from './offers.controller.js';
import { PriceListsController } from './price-lists.controller.js';
import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module.js';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { CreditNoteService } from './credit-note.service.js';
import { CreditNotesController } from './credit-notes.controller.js';
import { ReceiptService } from './receipt.service.js';
import { ReceiptsController } from './receipts.controller.js';
import { SalesOrderService } from './sales-order.service.js';
import {
  QuotesController,
  SalesOrderCloseController,
  SalesOrdersController,
} from './sales-orders.controller.js';
import { SalesInvoiceService } from './sales-invoice.service.js';
import { SalesInvoicesController } from './sales-invoices.controller.js';
import { SalesMasterController } from './sales-master.controller.js';

@Module({
  imports: [AuthModule, AccountingModule, ApprovalsModule, InventoryModule],
  controllers: [
    SalesMasterController,
    PriceListsController,
    OffersController,
    CommissionsController,
    SalesInvoicesController,
    CreditNotesController,
    InstallmentSalesController,
    ReceiptsController,
    QuotesController,
    SalesOrdersController,
    SalesOrderCloseController,
  ],
  exports: [SalesInvoiceService, CreditNoteService, ReceiptService, SalesOrderService],
  providers: [
    CommissionsService,
    SalesInvoiceService,
    CreditNoteService,
    ReceiptService,
    InstallmentSalesService,
    InvoiceCorrectionService,
    AuthzService,
    PermissionGuard,
    SalesOrderService,
  ],
})
export class SalesModule {}
