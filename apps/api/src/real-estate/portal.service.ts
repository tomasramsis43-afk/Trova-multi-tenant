import { createHash, randomBytes } from 'node:crypto';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { compare, sub } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import type { BranchScope } from '../authz/branch-scope.js';
import { companyDay } from '../clinic/common.js';
import type { Ctx } from '../restaurant/common.js';
import { audit, lockLease } from './common.js';
import { LeasesService } from './leases.service.js';

/** How many requests from the tenant may wait at once, so a link cannot flood the desk. */
const MAX_OPEN = 5;
/** How long after the contract's last day its page still opens, for what is left to settle. */
const DAYS_AFTER = 90;

export const hashLink = (token: string) => createHash('sha256').update(token).digest('hex');

@Injectable()
export class PortalService {
  constructor(private readonly leases: LeasesService) {}

  async status(tx: TenantTx, scope: BranchScope, leaseId: string) {
    const lease = await lockLease(tx, scope, leaseId);
    const link = await tx.reTenantLink.findFirst({
      where: { leaseId: lease.id, revokedAt: null },
      select: { createdAt: true },
    });
    return { since: link ? link.createdAt.toISOString().slice(0, 10) : null };
  }

  private revokeAll(tx: TenantTx, leaseId: string) {
    return tx.reTenantLink.updateMany({
      where: { leaseId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /** A new link; the one before stops working. Shown this once. */
  async create(tx: TenantTx, ctx: Ctx, scope: BranchScope, leaseId: string) {
    const lease = await lockLease(tx, scope, leaseId);
    if (lease.status === 'cancelled') throw new ConflictException({ code: 'LEASE_ENDED' });
    await this.revokeAll(tx, lease.id);
    const token = randomBytes(32).toString('base64url');
    await tx.reTenantLink.create({
      data: {
        tenantId: ctx.tenantId,
        leaseId: lease.id,
        tokenHash: hashLink(token),
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'portal.create', 're_lease', lease.id, {});
    return { token };
  }

  async revoke(tx: TenantTx, ctx: Ctx, scope: BranchScope, leaseId: string) {
    const lease = await lockLease(tx, scope, leaseId);
    if (!(await this.revokeAll(tx, lease.id)).count) {
      throw new NotFoundException({ code: 'PORTAL_LINK_NOT_FOUND' });
    }
    await audit(tx, ctx, 'portal.revoke', 're_lease', lease.id, {});
  }

  /** The contract behind a link; unknown, revoked, long over and called off are one answer. */
  private async leaseOf(tx: TenantTx, tenantId: string, tokenHash: string) {
    const link = await tx.reTenantLink.findFirst({
      where: { tokenHash, revokedAt: null },
      select: { leaseId: true },
    });
    const lease = link ? await tx.reLease.findUnique({ where: { id: link.leaseId } }) : null;
    const today = toDate(await companyDay(tx, tenantId));
    const last = lease?.endedOn ?? lease?.endDate;
    if (!lease || lease.status === 'cancelled' || +today - +last! > DAYS_AFTER * 86_400_000) {
      throw new NotFoundException({ code: 'PORTAL_LINK_NOT_FOUND' });
    }
    return lease;
  }

  /** What the tenant sees: their own contract, what is due on it, and their requests. */
  async view(tx: TenantTx, tenantId: string, tokenHash: string) {
    const lease = await this.leaseOf(tx, tenantId, tokenHash);
    const full = await this.leases.get(tx, { kind: 'company' }, lease.id);
    const company = await tx.tenant.findFirstOrThrow({
      select: { legalName: true, tradeName: true, baseCurrency: true },
    });
    const today = await companyDay(tx, tenantId);
    const requests = await tx.reRequest.findMany({
      // Their own reports only: what the desk writes down is not for the tenant.
      where: { leaseId: lease.id, createdBy: null },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { title: true, status: true, reportedOn: true },
    });
    return {
      company: company.tradeName ?? company.legalName,
      currency: company.baseCurrency,
      number: full.number,
      tenant: full.tenant,
      property: full.property,
      unit: full.unit,
      startDate: full.startDate,
      endDate: full.endDate,
      status: full.status,
      depositHeld: full.depositHeld,
      installments: full.installments
        .filter((i) => !i.cancelled)
        .map((i) => {
          const open = sub(i.amount, i.paid);
          return {
            note: i.note,
            dueDate: i.dueDate,
            amount: i.amount,
            paid: i.paid,
            open: compare(open, '0') > 0 ? open : '0',
            overdue: compare(open, '0') > 0 && i.dueDate < today,
          };
        }),
      canRequest: full.status === 'active' && full.endDate >= today,
      requests: requests.map((r) => ({
        title: r.title,
        status: r.status,
        reportedOn: r.reportedOn.toISOString().slice(0, 10),
      })),
    };
  }

  async request(
    tx: TenantTx,
    tenantId: string,
    tokenHash: string,
    input: { title: string; details: string | null },
  ) {
    const found = await this.leaseOf(tx, tenantId, tokenHash);
    const lease = await lockLease(tx, { kind: 'company' }, found.id);
    // Asked again under the lock: the link may have been stopped meanwhile.
    await this.leaseOf(tx, tenantId, tokenHash);
    const today = toDate(await companyDay(tx, tenantId));
    if (lease.status !== 'active' || lease.endDate < today) {
      throw new ConflictException({ code: 'LEASE_ENDED' });
    }
    const open = await tx.reRequest.count({
      where: { leaseId: lease.id, status: 'open', createdBy: null },
    });
    if (open >= MAX_OPEN) throw new ConflictException({ code: 'TOO_MANY_REQUESTS' });
    await tx.reRequest.create({
      data: {
        tenantId,
        branchId: lease.branchId,
        unitId: lease.unitId,
        leaseId: lease.id,
        title: input.title,
        details: input.details,
        reportedOn: today,
      },
      select: { id: true },
    });
  }
}
