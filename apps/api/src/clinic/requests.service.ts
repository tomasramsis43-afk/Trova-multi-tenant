import {
  BadRequestException,
  HttpException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { addDays, fmt, toDate } from '../accounting/dates.js';
import { NotifyService } from '../notifications/notify.service.js';
import { lockFor } from '../website/common.js';
import { AppointmentsService } from './appointments.service.js';
import { audit, companyDay, type Ctx } from './common.js';

/** How far ahead a visitor may ask. */
export const REQUEST_DAYS = 60;
const OPEN_PER_PHONE = 5;
// Above this many waiting, a flood is likelier than a queue: the visitor is told to call.
const OPEN_PER_COMPANY = 200;

/** The last nine digits: the same number with or without its country code or leading zero. */
export const phoneKey = (phone: string): string => phone.replace(/\D/g, '').slice(-9);

export async function webRequestsOn(tx: TenantTx, modules: Set<string>, tenantId: string) {
  if (!modules.has('clinic')) return false;
  const s = await tx.clinicSettings.findUnique({
    where: { tenantId },
    select: { webRequests: true },
  });
  return s?.webRequests ?? false;
}

export interface WebRequest {
  name: string;
  phone: string;
  doctorId?: string | undefined;
  departmentId?: string | undefined;
  date: string;
  part: 'any' | 'morning' | 'afternoon' | 'evening';
  note: string | null;
}

const WITH_NAMES = {
  provider: { select: { id: true, name: true } },
  department: { select: { id: true, name: true } },
  booking: {
    select: {
      date: true,
      startMinute: true,
      status: true,
      provider: { select: { name: true } },
    },
  },
} satisfies Prisma.ClinicAppointmentRequestInclude;

@Injectable()
export class AppointmentRequestsService {
  constructor(
    private readonly appointments: AppointmentsService,
    private readonly notices: NotifyService,
  ) {}

  // ---------- the visitor ----------

  /** Doctors and departments by name, and the days that can be asked for. */
  async form(tx: TenantTx, tenantId: string) {
    const rows = await tx.clinicDoctor.findMany({
      where: {
        provider: { isActive: true },
        department: { isActive: true, branch: { isActive: true } },
      },
      select: {
        providerId: true,
        provider: { select: { name: true } },
        department: { select: { id: true, name: true, branch: { select: { nameAr: true } } } },
      },
      orderBy: [{ provider: { name: 'asc' } }, { providerId: 'asc' }],
    });
    const departments = new Map(rows.map((r) => [r.department.id, r.department]));
    const all = [...departments.values()];
    const today = await companyDay(tx, tenantId);
    return {
      today,
      last: fmt(addDays(toDate(today), REQUEST_DAYS)),
      departments: all
        .map((d) => ({
          id: d.id,
          // Two branches may each have one of this name.
          name: all.some((o) => o.id !== d.id && o.name === d.name)
            ? `${d.name} (${d.branch.nameAr})`
            : d.name,
        }))
        .sort((a, b) => a.name.localeCompare(b.name, 'ar')),
      doctors: rows.map((r) => ({
        id: r.providerId,
        name: r.provider.name,
        departmentId: r.department.id,
      })),
    };
  }

  /** Answers nothing about the phone: a number with enough open requests is silently kept out. */
  async receive(tx: TenantTx, tenantId: string, input: WebRequest): Promise<void> {
    const today = await companyDay(tx, tenantId);
    if (input.date < today || input.date > fmt(addDays(toDate(today), REQUEST_DAYS))) {
      throw new BadRequestException({ code: 'DATE_RANGE' });
    }
    if (input.doctorId) {
      const found = await tx.clinicDoctor.count({
        where: {
          providerId: input.doctorId,
          provider: { isActive: true },
          department: { isActive: true, branch: { isActive: true } },
        },
      });
      if (!found) throw new BadRequestException({ code: 'PROVIDER_NOT_FOUND' });
    }
    if (input.departmentId) {
      const found = await tx.clinicDepartment.count({
        where: { id: input.departmentId, isActive: true, branch: { isActive: true } },
      });
      if (!found) throw new BadRequestException({ code: 'DEPARTMENT_NOT_FOUND' });
    }
    const key = phoneKey(input.phone);
    await lockFor(tx, 'clinic_request', tenantId);
    // A request whose day has passed no longer holds the number back.
    const live = { status: 'pending' as const, preferredDate: { gte: toDate(today) } };
    const open = await tx.clinicAppointmentRequest.count({ where: { ...live, phoneKey: key } });
    if (open >= OPEN_PER_PHONE) return;
    if ((await tx.clinicAppointmentRequest.count({ where: live })) >= OPEN_PER_COMPANY) {
      throw new HttpException({ code: 'REQUESTS_FULL' }, 429);
    }
    // One notice for a burst, not one for every request of it.
    const quiet = await tx.clinicAppointmentRequest.count({
      where: { createdAt: { gt: new Date(Date.now() - 600_000) } },
    });
    await tx.clinicAppointmentRequest.createMany({
      data: [
        {
          tenantId,
          name: input.name,
          phone: input.phone,
          phoneKey: key,
          providerId: input.doctorId ?? null,
          departmentId: input.departmentId ?? null,
          preferredDate: toDate(input.date),
          dayPart: input.part,
          note: input.note,
        },
      ],
    });
    if (quiet) return;
    await this.notices.notify(
      tx,
      tenantId,
      await this.notices.holders(tx, tenantId, 'clinic.appointments.manage'),
      {
        kind: 'clinic.request',
        titleAr: 'طلب موعد جديد من الموقع',
        titleEn: 'New appointment request from the website',
        link: '/clinic/requests',
      },
    );
  }

  // ---------- the desk ----------

  async pendingCount(tx: TenantTx) {
    return { pending: await tx.clinicAppointmentRequest.count({ where: { status: 'pending' } }) };
  }

  /** Pending first, the longest waiting at the top; then the latest decided. */
  async list(tx: TenantTx, seesPatients: boolean) {
    const pending = await tx.clinicAppointmentRequest.findMany({
      where: { status: 'pending' },
      include: WITH_NAMES,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 400,
    });
    const decided = await tx.clinicAppointmentRequest.findMany({
      where: { status: { not: 'pending' } },
      include: WITH_NAMES,
      orderBy: [{ decidedAt: 'desc' }, { id: 'desc' }],
      take: 50,
    });
    const matches = seesPatients ? await this.matches(tx, pending) : [];
    return [...pending, ...decided].map((r) => ({
      id: r.id,
      status: r.status,
      name: r.name,
      phone: r.phone,
      doctor: r.provider,
      department: r.department,
      date: fmt(r.preferredDate),
      part: r.dayPart,
      note: r.note,
      createdAt: r.createdAt.toISOString(),
      declineReason: r.declineReason,
      booking: r.booking
        ? {
            date: fmt(r.booking.date),
            startMinute: r.booking.startMinute,
            status: r.booking.status,
            doctor: r.booking.provider.name,
          }
        : null,
      // Patients whose phone ends in the same digits: the desk chooses, nothing is matched alone.
      matches:
        r.status === 'pending'
          ? matches
              .filter((m) => m.key === r.phoneKey)
              .map((m) => ({ id: m.id, name: m.name, fileNo: m.fileNo }))
          : [],
    }));
  }

  private async matches(tx: TenantTx, rows: { phoneKey: string }[]) {
    const keys = [...new Set(rows.map((r) => r.phoneKey))];
    if (!keys.length) return [];
    return tx.$queryRaw<{ id: string; name: string; fileNo: string; key: string }[]>`
      SELECT id, name, file_no AS "fileNo",
             right(regexp_replace(phone, '[^0-9]', '', 'g'), 9) AS key
        FROM clinic_patients
       WHERE is_active AND phone IS NOT NULL
         AND right(regexp_replace(phone, '[^0-9]', '', 'g'), 9) = ANY(${keys})
       ORDER BY file_no
       LIMIT 500`;
  }

  /** Every decision starts here, so a request is decided once. */
  private async expectPending(tx: TenantTx, id: string): Promise<void> {
    await tx.$executeRaw`SELECT 1 FROM clinic_appointment_requests WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.clinicAppointmentRequest.findUnique({
      where: { id },
      select: { status: true },
    });
    if (!row) throw new NotFoundException({ code: 'REQUEST_NOT_FOUND' });
    if (row.status !== 'pending') throw new ConflictException({ code: 'REQUEST_DECIDED' });
  }

  async confirm(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: {
      patientId: string;
      doctorId: string;
      date: string;
      startMinute: number;
      outsideHours?: boolean | undefined;
    },
  ) {
    await this.expectPending(tx, id);
    const booked = await this.appointments.create(tx, ctx, {
      patientId: input.patientId,
      providerId: input.doctorId,
      date: input.date,
      startMinute: input.startMinute,
      ...(input.outsideHours ? { outsideHours: true } : {}),
    });
    await tx.clinicAppointmentRequest.update({
      where: { id },
      data: {
        status: 'confirmed',
        patientId: input.patientId,
        bookingId: booked.id,
        decidedBy: ctx.userId,
        decidedAt: new Date(),
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'request.confirm', 'clinic_appointment_request', id, {
      bookingId: booked.id,
    });
    return booked;
  }

  async decline(tx: TenantTx, ctx: Ctx, id: string, reason: string): Promise<void> {
    await this.expectPending(tx, id);
    await tx.clinicAppointmentRequest.update({
      where: { id },
      data: {
        status: 'declined',
        declineReason: reason,
        decidedBy: ctx.userId,
        decidedAt: new Date(),
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'request.decline', 'clinic_appointment_request', id);
  }

  // ---------- the switch ----------

  async settings(tx: TenantTx, tenantId: string) {
    const s = await tx.clinicSettings.findUnique({
      where: { tenantId },
      select: { webRequests: true },
    });
    return { webRequests: s?.webRequests ?? false };
  }

  async saveSettings(tx: TenantTx, ctx: Ctx, webRequests: boolean) {
    await tx.clinicSettings.upsert({
      where: { tenantId: ctx.tenantId },
      create: { tenantId: ctx.tenantId, webRequests },
      update: { webRequests },
      select: { tenantId: true },
    });
    await audit(tx, ctx, 'request.settings', 'clinic_settings', ctx.tenantId, { webRequests });
    return { webRequests };
  }
}
