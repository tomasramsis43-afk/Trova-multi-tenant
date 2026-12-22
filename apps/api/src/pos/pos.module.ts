import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { SalesModule } from '../sales/sales.module.js';
import { PosController } from './pos.controller.js';
import { PosSettingsController } from './pos-settings.controller.js';
import { PosService } from './pos.service.js';

@Module({
  imports: [AuthModule, AccountingModule, SalesModule],
  controllers: [PosController, PosSettingsController],
  providers: [PosService, AuthzService, PermissionGuard],
})
export class PosModule {}
