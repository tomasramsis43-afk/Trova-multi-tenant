import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { PlatformController } from './platform.controller.js';
import { PlatformGuard } from './platform.guard.js';

@Module({
  imports: [AuthModule],
  controllers: [PlatformController],
  providers: [PlatformGuard],
})
export class PlatformModule {}
