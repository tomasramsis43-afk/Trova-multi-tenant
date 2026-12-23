import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { fmt } from '../accounting/dates.js';
import { writeAudit } from '../common/audit.js';
import {
  daysBetween,
  leaveBalance,
  type Country,
  type EndReasonKey,
  type LeaveTypeKey,
} from './rules.js';

export interface Ctx {
  tenantId: string;
  userId: string;
}

export interface EmployeeInput {
  branchId: string;
  costCenterId: string | null;
  code: string;
  nameAr: string;
  nameEn: string | null;
  nationalId: string | null;
  nationality: string | null;
  birthDate: Date | null;
  phone: string | null;
  email: string | null;
  jobTitle: string | null;
  department: string | null;
  hireDate: Date;
  contractType: 'open' | 'fixed';
  contractEnd: Date | null;
  annualLeaveDays: number | null;
  openingLeaveDays: string;
  openingLeaveDate: Date | null;
  notes: string | null;
}

export interface LeaveInput {
  type: LeaveTypeKey;
  startDate: Date;
  endDate: Date;
  days?: string;
  payPercent?: number;
  notes: string | null;
}

/** Changes to people and to what they are paid wait for each other, and for a payroll being made. */
export async function lockPayroll(tx: TenantTx, tenantId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'payroll:' + tenantId}))`;
}

export async function companyCountry(
  tx: TenantTx,
  tenantId: string,
): Promise<{ country: Country; currency: string }> {
  const t = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { countryCode: true, baseCurrency: true },
  });
  if (t.countryCode !== 'SA' && t.countryCode !== 'EG') {
    throw new ConflictException({ code: 'PAYROLL_COUNTRY_UNSUPPORTED' });
  }
  return { country: t.countryCode, currency: t.baseCurrency };
}

/** Employees and their leave. No wage is read or written here: that takes payroll permissions. */
@Injectable()
export class EmployeeService {
  async create(tx: TenantTx, ctx: Ctx, input: EmployeeInput): Promise<{ id: string }> {
    await this.check(tx, input);
    const e = await tx.employee.create({
      data: { ...input, tenantId: ctx.tenantId, createdBy: ctx.userId },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'employee.create', e.id, { code: input.code });
    return e;
  }

  async update(tx: TenantTx, ctx: Ctx, id: string, input: EmployeeInput): Promise<void> {
    await lockPayroll(tx, ctx.tenantId);
    const e = await this.find(tx, id);
    if (e.endDate && input.hireDate > e.endDate) {
      throw new BadRequestException({ code: 'HIRED_AFTER_END' });
    }
    if (fmt(input.hireDate) !== fmt(e.hireDate)) await this.refuseIfPaid(tx, id);
    await this.check(tx, input, id);
    await tx.employee.update({ where: { id }, data: input, select: { id: true } });
    await this.audit(tx, ctx, 'employee.update', id, { code: input.code });
  }

  async remove(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    await lockPayroll(tx, ctx.tenantId);
    const e = await this.find(tx, id);
    const used =
      (await tx.payrollSlip.count({ where: { employeeId: id } })) +
      (await tx.employeeLoan.count({ where: { employeeId: id } }));
    if (used > 0) throw new ConflictException({ code: 'EMPLOYEE_IN_USE' });
    await tx.employee.delete({ where: { id }, select: { id: true } });
    await this.audit(tx, ctx, 'employee.delete', id, { code: e.code });
  }

  async end(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: { endDate: Date; reason: EndReasonKey },
  ): Promise<void> {
    await lockPayroll(tx, ctx.tenantId);
    const e = await this.find(tx, id);
    if (e.endDate) throw new ConflictException({ code: 'EMPLOYEE_ENDED' });
    if (input.endDate < e.hireDate) throw new BadRequestException({ code: 'HIRED_AFTER_END' });
    const month = new Date(
      Date.UTC(input.endDate.getUTCFullYear(), input.endDate.getUTCMonth(), 1),
    );
    const paid = await tx.payrollSlip.findFirst({
      where: { employeeId: id, live: true, month: { gte: month } },
      select: { month: true },
      orderBy: { month: 'desc' },
    });
    if (paid) {
      throw new ConflictException({
        code: 'MONTH_ALREADY_PAID',
        month: fmt(paid.month).slice(0, 7),
      });
    }
    await tx.employee.update({
      where: { id },
      data: { endDate: input.endDate, endReason: input.reason },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'employee.end', id, {
      endDate: fmt(input.endDate),
      reason: input.reason,
    });
  }

  /** Undoes `end`, unless the final settlement has been made. */
  async reinstate(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    await lockPayroll(tx, ctx.tenantId);
    const e = await this.find(tx, id);
    if (!e.endDate) throw new ConflictException({ code: 'EMPLOYEE_ACTIVE' });
    const settled = await tx.payrollSlip.count({
      where: { employeeId: id, live: true, run: { kind: 'settlement' } },
    });
    if (settled > 0) throw new ConflictException({ code: 'EMPLOYEE_SETTLED' });
    await tx.employee.update({
      where: { id },
      data: { endDate: null, endReason: null },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'employee.reinstate', id, {});
  }

  // ---------- leave ----------

  async addLeave(tx: TenantTx, ctx: Ctx, id: string, input: LeaveInput): Promise<{ id: string }> {
    await lockPayroll(tx, ctx.tenantId);
    const e = await this.find(tx, id);
    const { startDate, endDate, type } = input;
    if (endDate < startDate) throw new BadRequestException({ code: 'BAD_RANGE' });
    if (startDate < e.hireDate || (e.endDate && endDate > e.endDate)) {
      throw new BadRequestException({ code: 'LEAVE_OUTSIDE_SERVICE' });
    }
    const calendar = daysBetween(startDate, endDate);
    if (calendar > 366 || Number(input.days ?? 0) > calendar) {
      throw new BadRequestException({ code: 'LEAVE_DAYS_INVALID' });
    }
    const clash = await tx.employeeLeave.count({
      where: { employeeId: id, startDate: { lte: endDate }, endDate: { gte: startDate } },
    });
    if (clash > 0) throw new ConflictException({ code: 'LEAVE_OVERLAP' });
    const { country } = await companyCountry(tx, ctx.tenantId);
    const payPercent =
      type === 'unpaid'
        ? 0
        : type !== 'sick'
          ? (input.payPercent ?? 100)
          : (input.payPercent ?? (country === 'SA' ? null : 75));
    if (payPercent !== 100) await this.refuseIfPaidIn(tx, id, startDate, endDate);
    const l = await tx.employeeLeave.create({
      data: {
        tenantId: ctx.tenantId,
        employeeId: id,
        type,
        startDate,
        endDate,
        days: input.days ?? String(calendar),
        payPercent,
        notes: input.notes,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'leave.create', id, { from: fmt(startDate), to: fmt(endDate) });
    return l;
  }

  async removeLeave(tx: TenantTx, ctx: Ctx, leaveId: string): Promise<void> {
    await lockPayroll(tx, ctx.tenantId);
    const l = await tx.employeeLeave.findUnique({ where: { id: leaveId } });
    if (!l) throw new NotFoundException({ code: 'LEAVE_NOT_FOUND' });
    if (l.payPercent !== 100) {
      await this.refuseIfPaidIn(tx, l.employeeId, l.startDate, l.endDate);
    }
    await tx.employeeLeave.delete({ where: { id: leaveId }, select: { id: true } });
    await this.audit(tx, ctx, 'leave.delete', l.employeeId, {
      from: fmt(l.startDate),
      to: fmt(l.endDate),
    });
  }

  /** Days of annual leave each of these people has on `asOf` (or on their last day). */
  async balances(
    tx: TenantTx,
    country: Country,
    employees: {
      id: string;
      hireDate: Date;
      endDate: Date | null;
      birthDate: Date | null;
      annualLeaveDays: number | null;
      openingLeaveDays: Prisma.Decimal;
      openingLeaveDate: Date | null;
    }[],
    asOf: Date,
  ): Promise<Map<string, string>> {
    const leaves = await tx.employeeLeave.findMany({
      where: { employeeId: { in: employees.map((e) => e.id) }, type: 'annual' },
      select: { employeeId: true, startDate: true, days: true },
    });
    const taken = new Map<string, { startDate: Date; days: string }[]>();
    for (const { employeeId, startDate, days } of leaves) {
      const l = { startDate, days: days.toFixed() };
      taken.set(employeeId, [...(taken.get(employeeId) ?? []), l]);
    }
    return new Map(
      employees.map((e) => [
        e.id,
        leaveBalance(
          { ...e, country, openingLeaveDays: e.openingLeaveDays.toFixed() },
          taken.get(e.id) ?? [],
          e.endDate && e.endDate < asOf ? e.endDate : asOf,
        ),
      ]),
    );
  }

  // ---------- internals ----------

  async find(tx: TenantTx, id: string) {
    const e = await tx.employee.findUnique({ where: { id } });
    if (!e) throw new NotFoundException({ code: 'EMPLOYEE_NOT_FOUND' });
    return e;
  }

  private async check(tx: TenantTx, input: EmployeeInput, id?: string): Promise<void> {
    const branch = await tx.branch.findUnique({
      where: { id: input.branchId },
      select: { isActive: true },
    });
    if (!branch?.isActive) throw new BadRequestException({ code: 'BRANCH_NOT_FOUND' });
    if (input.costCenterId) {
      const cc = await tx.costCenter.findUnique({
        where: { id: input.costCenterId },
        select: { isActive: true },
      });
      if (!cc?.isActive) throw new BadRequestException({ code: 'COST_CENTER_NOT_FOUND' });
    }
    const taken = await tx.employee.findFirst({
      where: { code: input.code, ...(id ? { id: { not: id } } : {}) },
      select: { id: true },
    });
    if (taken) throw new ConflictException({ code: 'EMPLOYEE_CODE_TAKEN' });
  }

  private async refuseIfPaid(tx: TenantTx, id: string): Promise<void> {
    if ((await tx.payrollSlip.count({ where: { employeeId: id, live: true } })) > 0) {
      throw new ConflictException({ code: 'EMPLOYEE_ALREADY_PAID' });
    }
  }

  /** Leave that lowers the wage must not slip in behind a month that is already settled. */
  private async refuseIfPaidIn(tx: TenantTx, id: string, from: Date, to: Date): Promise<void> {
    const paid = await tx.payrollSlip.findFirst({
      where: {
        employeeId: id,
        live: true,
        run: { status: { in: ['posted', 'pending_approval'] } },
        month: {
          gte: new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), 1)),
          lte: to,
        },
      },
      select: { month: true },
    });
    if (paid) {
      throw new ConflictException({
        code: 'MONTH_ALREADY_PAID',
        month: fmt(paid.month).slice(0, 7),
      });
    }
  }

  private audit(tx: TenantTx, ctx: Ctx, action: string, entityId: string, after: object) {
    return writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: `hr.${action}`,
      entity: 'employee',
      entityId,
      after: after as Prisma.InputJsonValue,
    });
  }
}
