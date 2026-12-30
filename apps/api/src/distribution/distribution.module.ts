import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { SalesModule } from '../sales/sales.module.js';
import { OpsService } from './ops.service.js';
import { PhoneService } from './phone.service.js';
import { DistributionController } from './distribution.controller.js';
import { FieldController } from './field.controller.js';
import { FieldService } from './field.service.js';
import { LoadsService } from './loads.service.js';
import { SettlementsService } from './settlements.service.js';
import { RepsService } from './reps.service.js';
import { RoutesService } from './routes.service.js';
import { VisitsService } from './visits.service.js';

@Module({
  imports: [AuthModule, InventoryModule, SalesModule, AccountingModule],
  controllers: [DistributionController, FieldController],
  providers: [
    FieldService,
    LoadsService,
    RepsService,
    RoutesService,
    VisitsService,
    PhoneService,
    OpsService,
    SettlementsService,
    AuthzService,
    PermissionGuard,
  ],
})
export class DistributionModule {}
