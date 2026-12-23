import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { PlatformSupportController } from './platform-support.controller.js';
import { PlatformController } from './platform.controller.js';
import { PlatformGuard } from './platform.guard.js';

@Module({
  imports: [AuthModule],
  controllers: [PlatformController, PlatformSupportController],
  providers: [PlatformGuard],
})
export class PlatformModule {}
