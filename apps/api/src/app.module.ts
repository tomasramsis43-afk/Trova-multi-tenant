import { type DynamicModule, Module } from '@nestjs/common';
import { ENV, type Env } from './config/env.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './health/health.module.js';
import { AuthModule } from './auth/auth.module.js';
import { MembersModule } from './members/members.module.js';
import { PaymentsModule } from './payments/payments.module.js';
import { PlatformModule } from './platform/platform.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { ApprovalsModule } from './approvals/approvals.module.js';
import { AccountingModule } from './accounting/accounting.module.js';
import { AttachmentsModule } from './attachments/attachments.module.js';
import { ImportsModule } from './imports/imports.module.js';
import { CrmModule } from './crm/crm.module.js';
import { HrModule } from './hr/hr.module.js';
import { InventoryModule } from './inventory/inventory.module.js';
import { MarketingModule } from './marketing/marketing.module.js';
import { DistributionModule } from './distribution/distribution.module.js';
import { PharmacyModule } from './pharmacy/pharmacy.module.js';
import { FleetModule } from './fleet/fleet.module.js';
import { HotelModule } from './hotel/hotel.module.js';
import { SchoolModule } from './school/school.module.js';
import { RealEstateModule } from './real-estate/real-estate.module.js';
import { ClinicModule } from './clinic/clinic.module.js';
import { MaintenanceModule } from './maintenance/maintenance.module.js';
import { ManufacturingModule } from './manufacturing/manufacturing.module.js';
import { EInvoicingModule } from './e-invoicing/e-invoicing.module.js';
import { FixedAssetsModule } from './fixed-assets/fixed-assets.module.js';
import { PosModule } from './pos/pos.module.js';
import { ProjectsModule } from './projects/projects.module.js';
import { PurchasesModule } from './purchases/purchases.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { RecurringModule } from './recurring/recurring.module.js';
import { RestaurantModule } from './restaurant/restaurant.module.js';
import { SalesModule } from './sales/sales.module.js';
import { ShopModule } from './shop/shop.module.js';
import { SupportModule } from './support/support.module.js';
import { WebsiteModule } from './website/website.module.js';

@Module({})
export class AppModule {
  static register(env: Env): DynamicModule {
    return {
      module: AppModule,
      global: true,
      imports: [
        DatabaseModule,
        HealthModule,
        AuthModule,
        NotificationsModule,
        MembersModule,
        ApprovalsModule,
        AccountingModule,
        InventoryModule,
        ManufacturingModule,
        MaintenanceModule,
        ClinicModule,
        DistributionModule,
        PharmacyModule,
        RealEstateModule,
        SchoolModule,
        FleetModule,
        HotelModule,
        SalesModule,
        CrmModule,
        MarketingModule,
        PurchasesModule,
        PosModule,
        RecurringModule,
        ReportsModule,
        RestaurantModule,
        EInvoicingModule,
        FixedAssetsModule,
        HrModule,
        ProjectsModule,
        ImportsModule,
        AttachmentsModule,
        WebsiteModule,
        ShopModule,
        SupportModule,
        PaymentsModule,
        PlatformModule,
      ],
      providers: [{ provide: ENV, useValue: env }],
      exports: [ENV],
    };
  }
}
