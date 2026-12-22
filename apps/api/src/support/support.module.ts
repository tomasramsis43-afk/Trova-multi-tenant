import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { SupportController } from './support.controller.js';

@Module({
  imports: [AuthModule],
  controllers: [SupportController],
  providers: [PermissionGuard, AuthzService],
})
export class SupportModule {}
