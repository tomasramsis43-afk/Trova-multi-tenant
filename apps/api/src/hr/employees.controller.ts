import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { Prisma, TenantTx } from '@trova/db';
import { DateOnly, fmt, toDate } from '../accounting/dates.js';
import { SessionGuard } from '../auth/session.guard.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { companyCountry, EmployeeService, type EmployeeInput } from './employee.service.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const uuid = z.string().uuid();
const optional = <T extends z.ZodType>(t: T) => t.nullable().default(null);
const leaveDays = z.string().regex(/^\d{1,3}(\.\d{1,2})?$/);

export const EmployeeBody = z.strictObject({
  branchId: uuid,
  costCenterId: optional(uuid),
  code: text(30),
  nameAr: text(200),
  nameEn: optional(text(200)),
  nationalId: optional(text(30)),
  nationality: optional(z.string().regex(/^[A-Z]{2}$/)),
  birthDate: optional(DateOnly),
  phone: optional(text(40)),
  email: optional(z.email().max(254)),
  jobTitle: optional(text(100)),
  department: optional(text(100)),
  hireDate: DateOnly,
  contractType: z.enum(['open', 'fixed']).default('open'),
  contractEnd: optional(DateOnly),
  annualLeaveDays: optional(z.number().int().min(0).max(365)),
  openingLeaveDays: leaveDays.default('0'),
  openingLeaveDate: optional(DateOnly),
  notes: optional(text(4000)),
});
const EndBody = z.strictObject({
  endDate: DateOnly,
  reason: z.enum([
    'resignation',
    'employer',
    'contract_end',
    'force_majeure',
    'for_cause',
    'retirement',
    'death',
  ]),
});
const LeaveBody = z.strictObject({
  type: z.enum(['annual', 'sick', 'maternity', 'other_paid', 'unpaid']),
  startDate: DateOnly,
  endDate: DateOnly,
  days: leaveDays.refine((v) => Number(v) > 0).optional(),
  payPercent: z.number().int().min(0).max(100).optional(),
  notes: optional(text(1000)),
});
const ListQuery = z.strictObject({
  status: z.enum(['active', 'ended']).default('active'),
  q: text(100).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});
const LeavesQuery = z.strictObject({
  from: DateOnly,
  to: DateOnly,
});

const day = (d: Date | null) => (d ? fmt(d) : null);
const orNull = (s: string | null) => (s ? toDate(s) : null);
const today = () => toDate(new Date().toISOString().slice(0, 10));

const parse = (b: z.infer<typeof EmployeeBody>): EmployeeInput => ({
  ...b,
  birthDate: orNull(b.birthDate),
  hireDate: toDate(b.hireDate),
  contractEnd: orNull(b.contractEnd),
  openingLeaveDate: orNull(b.openingLeaveDate),
});

@Controller('hr')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('hr')
export class EmployeesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly employees: EmployeeService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext(this.ctx(req), fn);
  }

  private ctx(req: AuthzRequest) {
    return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
  }

  @Get('employees')
  @RequirePermission('hr.employees.view')
  async list(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>,
  ) {
    const now = today();
    const where: Prisma.EmployeeWhereInput = {
      AND: [
        // Someone whose last day is still ahead is still here.
        q.status === 'active'
          ? { OR: [{ endDate: null }, { endDate: { gte: now } }] }
          : { endDate: { lt: now } },
        q.q
          ? {
              OR: [
                { nameAr: { contains: q.q, mode: 'insensitive' } },
                { nameEn: { contains: q.q, mode: 'insensitive' } },
                { code: { contains: q.q, mode: 'insensitive' } },
                { nationalId: { contains: q.q } },
                { phone: { contains: q.q } },
                { department: { contains: q.q, mode: 'insensitive' } },
              ],
            }
          : {},
      ],
    };
    return this.inTenant(req, async (tx) => {
      const { country } = await companyCountry(tx, req.auth!.tenantId!);
      const rows = await tx.employee.findMany({ where, orderBy: { code: 'asc' }, take: q.limit });
      const balances = await this.employees.balances(tx, country, rows, now);
      const away = new Set(
        (
          await tx.employeeLeave.findMany({
            where: { startDate: { lte: now }, endDate: { gte: now } },
            select: { employeeId: true },
          })
        ).map((l) => l.employeeId),
      );
      return {
        total: await tx.employee.count({ where }),
        rows: rows.map((e) => ({
          id: e.id,
          code: e.code,
          nameAr: e.nameAr,
          jobTitle: e.jobTitle,
          department: e.department,
          branchId: e.branchId,
          phone: e.phone,
          hireDate: fmt(e.hireDate),
          endDate: day(e.endDate),
          leaveBalance: balances.get(e.id)!,
          onLeave: away.has(e.id),
        })),
      };
    });
  }

  @Get('employees/:id')
  @RequirePermission('hr.employees.view')
  async one(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, async (tx) => {
      const { country } = await companyCountry(tx, req.auth!.tenantId!);
      const e = await this.employees.find(tx, id);
      const balance = (await this.employees.balances(tx, country, [e], today())).get(id)!;
      const leaves = await tx.employeeLeave.findMany({
        where: { employeeId: id },
        select: {
          id: true,
          type: true,
          startDate: true,
          endDate: true,
          days: true,
          payPercent: true,
          notes: true,
        },
        orderBy: { startDate: 'desc' },
      });
      return {
        id: e.id,
        branchId: e.branchId,
        costCenterId: e.costCenterId,
        code: e.code,
        nameAr: e.nameAr,
        nameEn: e.nameEn,
        nationalId: e.nationalId,
        nationality: e.nationality,
        phone: e.phone,
        email: e.email,
        jobTitle: e.jobTitle,
        department: e.department,
        contractType: e.contractType,
        endReason: e.endReason,
        annualLeaveDays: e.annualLeaveDays,
        notes: e.notes,
        birthDate: day(e.birthDate),
        hireDate: fmt(e.hireDate),
        contractEnd: day(e.contractEnd),
        endDate: day(e.endDate),
        openingLeaveDays: e.openingLeaveDays.toFixed(),
        openingLeaveDate: day(e.openingLeaveDate),
        leaveBalance: balance,
        leaves: leaves.map((l) => ({
          ...l,
          startDate: fmt(l.startDate),
          endDate: fmt(l.endDate),
          days: l.days.toFixed(),
        })),
      };
    });
  }

  @Post('employees')
  @HttpCode(201)
  @RequirePermission('hr.employees.manage')
  async create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(EmployeeBody)) body: z.infer<typeof EmployeeBody>,
  ) {
    return this.inTenant(req, (tx) => this.employees.create(tx, this.ctx(req), parse(body)));
  }

  @Put('employees/:id')
  @RequirePermission('hr.employees.manage')
  async update(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(EmployeeBody)) body: z.infer<typeof EmployeeBody>,
  ) {
    await this.inTenant(req, (tx) => this.employees.update(tx, this.ctx(req), id, parse(body)));
    return { id };
  }

  @Delete('employees/:id')
  @HttpCode(204)
  @RequirePermission('hr.employees.manage')
  async remove(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.inTenant(req, (tx) => this.employees.remove(tx, this.ctx(req), id));
  }

  @Post('employees/:id/end')
  @HttpCode(200)
  @RequirePermission('hr.employees.manage')
  async end(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(EndBody)) body: z.infer<typeof EndBody>,
  ) {
    await this.inTenant(req, (tx) =>
      this.employees.end(tx, this.ctx(req), id, { ...body, endDate: toDate(body.endDate) }),
    );
    return { id };
  }

  @Post('employees/:id/reinstate')
  @HttpCode(200)
  @RequirePermission('hr.employees.manage')
  async reinstate(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.inTenant(req, (tx) => this.employees.reinstate(tx, this.ctx(req), id));
    return { id };
  }

  // ---------- leave ----------

  @Get('leaves')
  @RequirePermission('hr.employees.view')
  async leaves(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(LeavesQuery)) q: z.infer<typeof LeavesQuery>,
  ) {
    const rows = await this.inTenant(req, (tx) =>
      tx.employeeLeave.findMany({
        where: { startDate: { lte: toDate(q.to) }, endDate: { gte: toDate(q.from) } },
        select: {
          id: true,
          type: true,
          startDate: true,
          endDate: true,
          days: true,
          payPercent: true,
          notes: true,
          employee: { select: { id: true, code: true, nameAr: true, department: true } },
        },
        orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
        take: 1000,
      }),
    );
    return rows.map((l) => ({
      ...l,
      startDate: fmt(l.startDate),
      endDate: fmt(l.endDate),
      days: l.days.toFixed(),
    }));
  }

  @Post('employees/:id/leaves')
  @HttpCode(201)
  @RequirePermission('hr.employees.manage')
  async addLeave(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(LeaveBody)) body: z.infer<typeof LeaveBody>,
  ) {
    return this.inTenant(req, (tx) =>
      this.employees.addLeave(tx, this.ctx(req), id, {
        ...body,
        startDate: toDate(body.startDate),
        endDate: toDate(body.endDate),
      }),
    );
  }

  @Delete('leaves/:id')
  @HttpCode(204)
  @RequirePermission('hr.employees.manage')
  async removeLeave(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.inTenant(req, (tx) => this.employees.removeLeave(tx, this.ctx(req), id));
  }
}
