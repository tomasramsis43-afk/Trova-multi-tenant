import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { CrmController } from './crm.controller.js';
import { CrmService } from './crm.service.js';

@Module({
  imports: [AuthModule],
  controllers: [CrmController],
  providers: [CrmService, AuthzService, PermissionGuard],
  exports: [CrmService],
})
export class CrmModule {}
