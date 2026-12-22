import { Module } from '@nestjs/common';
import { OutsideCallService } from './outside-call.service.js';

@Module({ providers: [OutsideCallService], exports: [OutsideCallService] })
export class IntegrationsModule {}
