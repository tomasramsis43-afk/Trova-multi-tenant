import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { SalesModule } from '../sales/sales.module.js';
import { LeasesService } from './leases.service.js';
import { OwnersService } from './owners.service.js';
import { UnitSalesService } from './unit-sales.service.js';
import { PropertiesService } from './properties.service.js';
import { BillsService } from './bills.service.js';
import { RequestsService } from './requests.service.js';
import { WebsiteModule } from '../website/website.module.js';
import { PublicTenantPortalController } from './portal.controller.js';
import { PortalService } from './portal.service.js';
import { RealEstateController } from './real-estate.controller.js';

@Module({
  imports: [AuthModule, SalesModule, AccountingModule, WebsiteModule],
  controllers: [RealEstateController, PublicTenantPortalController],
  providers: [
    PropertiesService,
    LeasesService,
    OwnersService,
    UnitSalesService,
    RequestsService,
    BillsService,
    PortalService,
    AuthzService,
    PermissionGuard,
  ],
})
export class RealEstateModule {}
