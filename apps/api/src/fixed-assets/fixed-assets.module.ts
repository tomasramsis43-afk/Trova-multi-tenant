import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module.js';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { FixedAssetsController } from './fixed-assets.controller.js';
import { FixedAssetsService } from './fixed-assets.service.js';

@Module({
  imports: [AuthModule, AccountingModule, ApprovalsModule],
  controllers: [FixedAssetsController],
  providers: [FixedAssetsService, AuthzService, PermissionGuard],
})
export class FixedAssetsModule {}
