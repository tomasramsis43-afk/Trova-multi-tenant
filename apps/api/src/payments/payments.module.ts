import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { IntegrationsModule } from '../integrations/integrations.module.js';
import { PaymentsController, PaymobWebhookController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';
import { RenewalReminder } from './renewal-reminder.js';

@Module({
  imports: [AuthModule, IntegrationsModule],
  controllers: [PaymentsController, PaymobWebhookController],
  providers: [PaymentsService, RenewalReminder, AuthzService, PermissionGuard],
})
export class PaymentsModule {}
