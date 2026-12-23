import { Module } from '@nestjs/common';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { AccountingController } from './accounting.controller.js';
import { ExpenseVouchersController } from './expenses.controller.js';
import { FxSettingsController, LatestRateController } from './fx.controller.js';
import {
  FxRevaluationController,
  FxUnrealizedSettingsController,
} from './fx-revaluation.controller.js';
import { FxRevaluationService } from './fx-revaluation.service.js';
import { JournalService } from './journal.service.js';
import { AccountingReportsController } from './reports.controller.js';

@Module({
  imports: [AuthModule, ApprovalsModule],
  controllers: [
    AccountingController,
    AccountingReportsController,
    ExpenseVouchersController,
    FxSettingsController,
    LatestRateController,
    FxRevaluationController,
    FxUnrealizedSettingsController,
  ],
  providers: [JournalService, FxRevaluationService, AuthzService, PermissionGuard],
  exports: [JournalService],
})
export class AccountingModule {}
