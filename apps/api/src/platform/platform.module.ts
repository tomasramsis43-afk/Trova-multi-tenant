import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { PlatformAccessController } from './platform-access.controller.js';
import {
  AnnouncementsController,
  PlatformAnnouncementsController,
} from './announcements.controller.js';
import { PlatformSupportController } from './platform-support.controller.js';
import { PlatformController } from './platform.controller.js';
import { PlatformGuard } from './platform.guard.js';

@Module({
  imports: [AuthModule],
  controllers: [
    PlatformController,
    PlatformSupportController,
    PlatformAnnouncementsController,
    PlatformAccessController,
    AnnouncementsController,
  ],
  providers: [PlatformGuard],
})
export class PlatformModule {}
