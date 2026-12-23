import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { SalesModule } from '../sales/sales.module.js';
import {
  ExpenseRecurringController,
  JournalRecurringController,
  SalesRecurringController,
} from './recurring.controller.js';
import { RecurringService } from './recurring.service.js';
import { RecurringScheduler } from './scheduler.js';

@Module({
  imports: [AuthModule, AccountingModule, SalesModule],
  controllers: [JournalRecurringController, ExpenseRecurringController, SalesRecurringController],
  providers: [RecurringService, RecurringScheduler, AuthzService, PermissionGuard],
})
export class RecurringModule {}
