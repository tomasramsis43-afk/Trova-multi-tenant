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
import { SalesInvoiceService } from './sales-invoice.service.js';
import { SalesInvoicesController } from './sales-invoices.controller.js';
import { SalesMasterController } from './sales-master.controller.js';

@Module({
  imports: [AuthModule, AccountingModule, ApprovalsModule, InventoryModule],
  controllers: [
    SalesMasterController,
    SalesInvoicesController,
    CreditNotesController,
    ReceiptsController,
  ],
  providers: [
    SalesInvoiceService,
    CreditNoteService,
    ReceiptService,
    AuthzService,
    PermissionGuard,
  ],
})
export class SalesModule {}
