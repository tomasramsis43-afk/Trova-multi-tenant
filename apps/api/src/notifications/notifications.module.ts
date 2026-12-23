import { Global, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { JobWorker } from '../jobs/worker.service.js';
import { NotificationsController } from './notifications.controller.js';
import { RemindersService } from './reminders.service.js';
import { NotifyService } from './notify.service.js';

@Global()
@Module({
  imports: [AuthModule],
  controllers: [NotificationsController],
  providers: [JobWorker, NotifyService, RemindersService, AuthzService, PermissionGuard],
  exports: [JobWorker, NotifyService],
})
export class NotificationsModule {}
