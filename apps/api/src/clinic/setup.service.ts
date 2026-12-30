import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { loginName } from '../auth/staff.js';
import { audit, expectBranch, isDuplicate, type Ctx } from './common.js';

export interface DoctorInput {
  name?: string;
  departmentId?: string;
  userId?: string | null;
  specialty?: string | null;
  phone?: string | null;
  fee?: string;
  slotMinutes?: number;
  room?: string | null;
  isActive?: boolean;
}

/** Departments and doctors. */
@Injectable()
export class ClinicSetupService {
  async departments(tx: TenantTx) {
    const rows = await tx.clinicDepartment.findMany({
      include: { branch: { select: { id: true, nameAr: true } } },
      orderBy: [{ name: 'asc' }],
    });
    return rows.map((d) => ({
      id: d.id,
      name: d.name,
      isActive: d.isActive,
      branch: { id: d.branch.id, name: d.branch.nameAr },
    }));
  }

  async createDepartment(tx: TenantTx, ctx: Ctx, input: { name: string; branchId: string }) {
    await expectBranch(tx, input.branchId);
    try {
      const row = await tx.clinicDepartment.create({ data: { tenantId: ctx.tenantId, ...input } });
      await audit(tx, ctx, 'department.create', 'clinic_department', row.id);
      return { id: row.id };
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'DEPARTMENT_EXISTS' });
      throw err;
    }
  }

  async updateDepartment(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: { name?: string; isActive?: boolean },
  ): Promise<void> {
    if (!(await tx.clinicDepartment.count({ where: { id } }))) {
      throw new NotFoundException({ code: 'DEPARTMENT_NOT_FOUND' });
    }
    try {
      await tx.clinicDepartment.update({ where: { id }, data: input });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'DEPARTMENT_EXISTS' });
      throw err;
    }
    await audit(tx, ctx, 'department.update', 'clinic_department', id);
  }

  async doctors(tx: TenantTx, withFees: boolean) {
    const rows = await tx.clinicDoctor.findMany({
      include: {
        provider: true,
        department: { select: { id: true, name: true } },
      },
      orderBy: [{ provider: { name: 'asc' } }, { providerId: 'asc' }],
    });
    const ids = rows.flatMap((r) => r.provider.userId ?? []);
    const users = await tx.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, email: true },
    });
    const emails = new Map(users.map((u) => [u.id, loginName(u.email)]));
    return rows.map((r) => ({
      id: r.providerId,
      name: r.provider.name,
      department: r.department,
      userId: r.provider.userId,
      login: r.provider.userId ? (emails.get(r.provider.userId) ?? null) : null,
      specialty: r.specialty,
      phone: r.phone,
      fee: withFees ? r.fee.toFixed() : null,
      slotMinutes: r.provider.slotMinutes,
      room: r.roomLabel,
      isActive: r.provider.isActive,
    }));
  }

  /** Members a doctor can be linked to, so that each sees their own day. */
  async members(tx: TenantTx) {
    const rows = await tx.membership.findMany({
      where: { status: 'active', expiresAt: null },
      select: { userId: true, user: { select: { email: true } } },
    });
    return rows.map((r) => ({ userId: r.userId, login: loginName(r.user.email) }));
  }

  private async department(tx: TenantTx, id: string) {
    const d = await tx.clinicDepartment.findUnique({ where: { id } });
    if (!d?.isActive) throw new BadRequestException({ code: 'DEPARTMENT_NOT_FOUND' });
    return d;
  }

  private async expectMember(tx: TenantTx, userId: string): Promise<void> {
    if (!(await tx.membership.count({ where: { userId, status: 'active', expiresAt: null } }))) {
      throw new BadRequestException({ code: 'MEMBER_NOT_FOUND' });
    }
  }

  async createDoctor(
    tx: TenantTx,
    ctx: Ctx,
    input: DoctorInput & { name: string; departmentId: string },
  ) {
    const department = await this.department(tx, input.departmentId);
    if (input.userId) await this.expectMember(tx, input.userId);
    let provider;
    try {
      provider = await tx.bookingProvider.create({
        data: {
          tenantId: ctx.tenantId,
          name: input.name,
          branchId: department.branchId,
          userId: input.userId ?? null,
          slotMinutes: input.slotMinutes ?? 20,
        },
      });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'DOCTOR_USER_TAKEN' });
      throw err;
    }
    await tx.clinicDoctor.create({
      data: {
        tenantId: ctx.tenantId,
        providerId: provider.id,
        departmentId: department.id,
        specialty: input.specialty ?? null,
        phone: input.phone ?? null,
        fee: input.fee ?? '0',
        roomLabel: input.room ?? null,
      },
    });
    await audit(tx, ctx, 'doctor.create', 'clinic_doctor', provider.id);
    return { id: provider.id };
  }

  async updateDoctor(tx: TenantTx, ctx: Ctx, id: string, input: DoctorInput): Promise<void> {
    const where = { tenantId_providerId: { tenantId: ctx.tenantId, providerId: id } };
    const found = await tx.clinicDoctor.findUnique({ where, include: { provider: true } });
    if (!found) throw new NotFoundException({ code: 'PROVIDER_NOT_FOUND' });
    // Only what changes is checked: a doctor who left can still be stopped.
    const department =
      input.departmentId && input.departmentId !== found.departmentId
        ? await this.department(tx, input.departmentId)
        : undefined;
    if (input.userId && input.userId !== found.provider.userId) {
      await this.expectMember(tx, input.userId);
    }
    try {
      await tx.bookingProvider.update({
        where: { id },
        data: {
          name: input.name,
          branchId: department?.branchId,
          userId: input.userId,
          slotMinutes: input.slotMinutes,
          isActive: input.isActive,
        },
      });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'DOCTOR_USER_TAKEN' });
      throw err;
    }
    await tx.clinicDoctor.update({
      where,
      data: {
        departmentId: input.departmentId,
        specialty: input.specialty,
        phone: input.phone,
        fee: input.fee,
        roomLabel: input.room,
      },
    });
    await audit(tx, ctx, 'doctor.update', 'clinic_doctor', id);
  }
}
