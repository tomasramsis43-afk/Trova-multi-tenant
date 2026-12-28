import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { DistributionController } from './distribution.controller.js';
import { RepsService } from './reps.service.js';
import { RoutesService } from './routes.service.js';
import { VisitsService } from './visits.service.js';

@Module({
  imports: [AuthModule],
  controllers: [DistributionController],
  providers: [RepsService, RoutesService, VisitsService, AuthzService, PermissionGuard],
})
export class DistributionModule {}
