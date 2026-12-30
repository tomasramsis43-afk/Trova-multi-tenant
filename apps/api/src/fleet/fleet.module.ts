import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { SalesModule } from '../sales/sales.module.js';
import { FleetContractsService } from './contracts.service.js';
import { FleetExpensesService } from './expenses.service.js';
import { FleetController } from './fleet.controller.js';
import { FleetRegistryService } from './registry.service.js';
import { RentalsService } from './rentals.service.js';
import { FleetUpkeepService } from './upkeep.service.js';
import { TripsService } from './trips.service.js';

@Module({
  imports: [AuthModule, SalesModule, AccountingModule],
  controllers: [FleetController],
  providers: [
    FleetUpkeepService,
    FleetRegistryService,
    TripsService,
    FleetContractsService,
    RentalsService,
    FleetExpensesService,
    AuthzService,
    PermissionGuard,
  ],
})
export class FleetModule {}
