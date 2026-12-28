import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { PharmacyController } from './pharmacy.controller.js';

@Module({
  imports: [AuthModule],
  controllers: [PharmacyController],
  providers: [AuthzService, PermissionGuard],
})
export class PharmacyModule {}
