import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { SalesModule } from '../sales/sales.module.js';
import { GroupsService } from './groups.service.js';
import { HotelController } from './hotel.controller.js';
import { StayMoneyService } from './money.service.js';
import { HotelReportsService } from './reports.service.js';
import { ReservationsService } from './reservations.service.js';
import { RoomsService } from './rooms.service.js';

@Module({
  imports: [AuthModule, SalesModule, AccountingModule],
  controllers: [HotelController],
  providers: [
    RoomsService,
    ReservationsService,
    GroupsService,
    StayMoneyService,
    HotelReportsService,
    AuthzService,
    PermissionGuard,
  ],
})
export class HotelModule {}
