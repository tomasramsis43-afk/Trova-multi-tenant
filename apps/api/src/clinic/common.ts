import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { AuthzService } from '../authz/authz.service.js';
import type { AuthzRequest } from '../authz/permission.guard.js';
import { writeAudit } from '../common/audit.js';
import type { Ctx } from '../restaurant/common.js';

export {
  ctxOf,
  expectBranch,
  inTenant,
  isDuplicate,
  needAny,
  text,
  uuid,
  type Ctx,
} from '../restaurant/common.js';

export const money = z.string().regex(/^\d{1,12}(\.\d{1,6})?$/);
export const phone = z
  .string()
  .trim()
  .regex(/^\+?[0-9 ()-]{6,20}$/);

export const may = (req: AuthzRequest, permission: string): boolean =>
  AuthzService.allows(req.grants!, permission);

export function need(req: AuthzRequest, permission: string): void {
  if (may(req, permission)) return;
  throw new ForbiddenException({ code: 'PERMISSION_DENIED', permission });
}

/**
 * Anyone who works in the clinic: a right that only reads (an auditor, a support visit) is not
 * enough to report a fault or an incident.
 */
export const CLINIC_STAFF = [
  'clinic.patients.manage',
  'clinic.appointments.manage',
  'clinic.records.write',
  'clinic.nursing.write',
  'clinic.billing.collect',
  'clinic.billing.adjust',
  'clinic.inpatient.manage',
  'clinic.emergency.manage',
  'clinic.lab.manage',
  'clinic.lab.verify',
  'clinic.setup.manage',
  'clinic.payouts.manage',
  'clinic.equipment.manage',
  'clinic.quality.manage',
  'clinic.blood.manage',
  'clinic.sterilization.manage',
] as const;

/** A merged file is empty: reading it would show a patient with no history. */
export async function expectNotMerged(tx: TenantTx, patientId: string): Promise<void> {
  if (await tx.clinicPatient.count({ where: { id: patientId, mergedIntoId: { not: null } } })) {
    throw new ConflictException({ code: 'PATIENT_MERGED' });
  }
}

/** Allergies, chronic conditions and medical notes. */
export const seesRecords = (req: AuthzRequest): boolean => may(req, 'clinic.records.view');

/** The day and the minute of the day on the company's own clock. */
export async function companyNow(
  tx: TenantTx,
  tenantId: string,
): Promise<{ date: string; minute: number }> {
  const { timezone } = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { timezone: true },
  });
  const now = new Date();
  const [hour, minute] = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
    .format(now)
    .split(':')
    .map(Number);
  return {
    date: new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(now),
    minute: hour! * 60 + minute!,
  };
}

/** The day a moment fell on, on the company's own calendar. */
export async function companyDateOf(tx: TenantTx, tenantId: string, at: Date): Promise<string> {
  const { timezone } = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { timezone: true },
  });
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(at);
}

/** Today on the company's own calendar. */
export const companyDay = async (tx: TenantTx, tenantId: string): Promise<string> =>
  (await companyNow(tx, tenantId)).date;

/** Ids and file numbers only: patient details never go into the audit log. */
export function audit(
  tx: TenantTx,
  ctx: Ctx,
  action: string,
  entity: string,
  entityId: string,
  after: object = {},
): Promise<void> {
  return writeAudit(tx, {
    tenantId: ctx.tenantId,
    actorId: ctx.userId,
    action: `clinic.${action}`,
    entity,
    entityId,
    after,
  });
}
