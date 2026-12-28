import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { DistributionController } from './distribution.controller.js';
import { LoadsService } from './loads.service.js';
import { RepsService } from './reps.service.js';
import { RoutesService } from './routes.service.js';
import { VisitsService } from './visits.service.js';

@Module({
  imports: [AuthModule, InventoryModule],
  controllers: [DistributionController],
  providers: [
    LoadsService,
    RepsService,
    RoutesService,
    VisitsService,
    AuthzService,
    PermissionGuard,
  ],
})
export class DistributionModule {}
