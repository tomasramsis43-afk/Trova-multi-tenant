import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { ReportsController } from './reports.controller.js';

@Module({
  imports: [AuthModule],
  controllers: [ReportsController],
  providers: [AuthzService, PermissionGuard],
})
export class ReportsModule {}
