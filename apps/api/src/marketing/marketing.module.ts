import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { CampaignsController } from './campaigns.controller.js';
import { CampaignsService } from './campaigns.service.js';
import { UnsubscribeController } from './public.controller.js';
import { CampaignSender } from './sender.js';

@Module({
  imports: [AuthModule],
  controllers: [CampaignsController, UnsubscribeController],
  providers: [CampaignsService, CampaignSender, AuthzService, PermissionGuard],
})
export class MarketingModule {}
