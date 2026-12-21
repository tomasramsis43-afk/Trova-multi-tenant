import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { SuppliersController } from './suppliers.controller.js';

@Module({
  imports: [AuthModule],
  controllers: [SuppliersController],
  providers: [AuthzService, PermissionGuard],
})
export class PurchasesModule {}
