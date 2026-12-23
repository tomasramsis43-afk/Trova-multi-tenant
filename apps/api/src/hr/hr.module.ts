import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module.js';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { EmployeeService } from './employee.service.js';
import { EmployeesController } from './employees.controller.js';
import { PayrollController } from './payroll.controller.js';
import { PayrollService } from './payroll.service.js';

/** Two apps on one set of employees: `hr` (files and leave) and `payroll`, which needs it. */
@Module({
  imports: [AuthModule, AccountingModule, ApprovalsModule],
  controllers: [EmployeesController, PayrollController],
  providers: [EmployeeService, PayrollService, AuthzService, PermissionGuard],
})
export class HrModule {}
