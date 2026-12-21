import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { MembersController } from './members.controller.js';

@Module({
  imports: [AuthModule],
  controllers: [MembersController],
  providers: [AuthzService, PermissionGuard],
})
export class MembersModule {}
