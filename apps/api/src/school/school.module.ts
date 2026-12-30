import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { SalesModule } from '../sales/sales.module.js';
import { AcademicsService } from './academics.service.js';
import { FamilyService } from './family.service.js';
import { FeesService } from './fees.service.js';
import { RegistryService } from './registry.service.js';
import { SchoolController } from './school.controller.js';
import { TimetableService } from './timetable.service.js';

@Module({
  imports: [AuthModule, SalesModule],
  controllers: [SchoolController],
  providers: [
    RegistryService,
    FeesService,
    AcademicsService,
    TimetableService,
    FamilyService,
    AuthzService,
    PermissionGuard,
  ],
})
export class SchoolModule {}
