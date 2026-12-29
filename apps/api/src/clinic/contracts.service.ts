import { ConflictException, Injectable } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import {
  add,
  allocate,
  compare,
  currencyDecimals,
  isZero,
  mul,
  roundToCurrency,
  sub,
} from '@trova/money';
import { liveInvoices } from '../projects/billed.js';
import {
  billOf,
  priceLine,
  type KindRate,
  type NamedRate,
  type PricedLine,
  type ServiceKind,
} from './contract.js';

/** One thing to be billed. `key` is how an approval names it; `target` how a named price does. */
export interface BillLine {
  key: string;
  kind: ServiceKind;
  target?: string;
  list: string;
  /** Not the named service whole (a follow-up, an emergency fee): its fixed price is not for it. */
  other?: boolean;
}

export interface Rules {
  rates: Map<ServiceKind, KindRate>;
  named: Map<string, NamedRate>;
}

export async function rulesOf(tx: TenantTx, insurerId: string): Promise<Rules> {
  const rates = await tx.clinicInsurerRate.findMany({ where: { insurerId } });
  const prices = await tx.clinicInsurerPrice.findMany({ where: { insurerId } });
  return {
    rates: new Map(
      rates.map((r) => [
        r.kind as ServiceKind,
        { ...r, discountPercent: r.discountPercent.toFixed() },
      ]),
    ),
    named: new Map(
      prices.map((p) => [
        p.testId
          ? `test:${p.testId}`
          : p.procedureId
            ? `procedure:${p.procedureId}`
            : `provider:${p.providerId}`,
        { ...p, price: p.price?.toFixed() ?? null },
      ]),
    ),
  };
}

export function priceUnder(rules: Rules, line: BillLine, currency: string): PricedLine {
  const named = line.target ? rules.named.get(line.target) : undefined;
  return priceLine(
    line.list,
    rules.rates.get(line.kind),
    named && line.other ? { ...named, price: null } : named,
    currency,
  );
}

/** Nights at the present bed; in and out on one day is still a day. */
export function nightsOf(from: Date, to: Date, before: number): number {
  const n = Math.max(0, Math.round((to.getTime() - from.getTime()) / 86_400_000));
  return before + n === 0 ? 1 : n;
}

/**
 * What a stay is made of, at the prices kept on each thing. `operations`: which ones count.
 */
export async function stayLines(
  tx: TenantTx,
  admissionId: string,
  until: Date,
  operations: ('scheduled' | 'in_progress' | 'done')[],
) {
  const a = await tx.clinicAdmission.findUniqueOrThrow({
    where: { id: admissionId },
    select: {
      dailyPrice: true,
      segmentDay: true,
      nightsBefore: true,
      billedBefore: true,
      orders: {
        where: { status: { not: 'cancelled' } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, testId: true, kind: true, name: true, price: true },
      },
      operations: {
        where: { status: { in: operations } },
        orderBy: [{ date: 'asc' }, { id: 'asc' }],
        select: { id: true, procedureId: true, name: true, price: true },
      },
      supplies: {
        where: { returned: false },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, name: true, amount: true },
      },
    },
  });
  const n = nightsOf(a.segmentDay, until, a.nightsBefore);
  const room: BillLine & { name: string } = {
    key: 'room',
    kind: 'room',
    name: 'الإقامة بالقسم الداخلي',
    list: add(a.billedBefore.toFixed(), mul(a.dailyPrice.toFixed(), String(n))),
  };
  return [
    room,
    ...a.orders.map((o) => ({
      key: `order:${o.id}`,
      kind: o.kind as ServiceKind,
      target: `test:${o.testId}`,
      name: o.name,
      list: o.price.toFixed(),
    })),
    ...a.operations.map((o) => ({
      key: `operation:${o.id}`,
      kind: 'operation' as const,
      target: `procedure:${o.procedureId}`,
      name: o.name,
      list: o.price.toFixed(),
    })),
    ...a.supplies.map((s) => ({
      key: `supply:${s.id}`,
      kind: 'supply' as const,
      name: s.name,
      list: s.amount.toFixed(),
    })),
  ];
}

/** A total set by hand is spread over the parts, so that the lines still add up to it. */
export function spreadTotal<T extends BillLine>(lines: T[], total: string, currency: string): T[] {
  const whole = roundToCurrency(total, currency);
  const sum = add('0', ...lines.map((l) => roundToCurrency(l.list, currency)));
  if (compare(sum, whole) === 0) return lines;
  if (isZero(sum)) return [{ ...lines[0]!, list: whole }];
  const parts = allocate(
    whole,
    lines.map((l) => l.list),
    currencyDecimals(currency),
  );
  return lines.map((l, i) => ({ ...l, list: parts[i]! }));
}

export interface Claimant {
  patientId: string;
  /** The day of service, and the last day of it for a stay. */
  on: Date;
  until?: Date;
  bookingId?: string;
  admissionId?: string;
  /** Treatment comes first: the approval may follow, so nothing waits for it. */
  emergency?: boolean;
}

export type Cover = Awaited<ReturnType<ContractService['cover']>>;
/** A cover with figures: `none` null when it can be billed. */
export type Covered = Extract<Cover, { billed: string }>;

@Injectable()
export class ContractService {
  /**
   * What the patient's insurer would carry of these lines, under its contract as it is today and
   * the approvals it gave. `none` says why nothing can go to it.
   */
  async cover(tx: TenantTx, tenantId: string, who: Claimant, lines: BillLine[]) {
    const p = await tx.clinicPatient.findUniqueOrThrow({
      where: { id: who.patientId },
      select: { memberNo: true, copayPercent: true, policyExpiry: true, insurer: true },
    });
    const insurer = p.insurer;
    if (!insurer?.isActive) return { none: 'NO_POLICY' as const };
    if (p.policyExpiry && p.policyExpiry < who.on) return { none: 'POLICY_EXPIRED' as const };
    if (
      (insurer.contractTo && insurer.contractTo < who.on) ||
      (insurer.contractFrom && insurer.contractFrom > who.on)
    ) {
      return { none: 'CONTRACT_ENDED' as const, insurer };
    }
    const { baseCurrency: currency } = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { baseCurrency: true },
    });
    const rules = await rulesOf(tx, insurer.id);
    const priced = lines.map((l) => ({
      ...priceUnder(rules, l, currency),
      key: l.key,
      kind: l.kind,
      approval: null as string | null,
    }));

    const approvals = await tx.clinicApproval.findMany({
      where: {
        insurerId: insurer.id,
        status: { in: ['approved', 'partial', 'rejected'] },
        ...(who.admissionId
          ? { admissionId: who.admissionId }
          : { bookingId: who.bookingId ?? null }),
      },
      include: { lines: true },
      orderBy: [{ repliedAt: 'desc' }, { number: 'desc' }],
    });
    const until = who.until ?? who.on;
    const inForce = approvals.filter(
      (a) =>
        a.status !== 'rejected' &&
        (!a.validTo || a.validTo >= who.on) &&
        (!a.validFrom || a.validFrom <= until),
    );
    for (const line of priced) {
      // The newest answer about this line counts.
      for (const a of approvals) {
        const said = a.lines.find(
          (x) =>
            line.key ===
            (x.orderId
              ? `order:${x.orderId}`
              : x.operationId
                ? `operation:${x.operationId}`
                : x.kind),
        );
        if (said?.decision === 'rejected') {
          // What the insurer refused is the patient's, at list price.
          Object.assign(line, { covered: false, price: line.list, needsApproval: false });
          break;
        }
        if (said?.decision === 'approved' && inForce.includes(a)) {
          line.approval = a.id;
          break;
        }
      }
    }

    const bill = billOf(
      priced,
      p.copayPercent ?? insurer.copayPercent,
      insurer.copayMax?.toFixed() ?? null,
      currency,
    );
    const changed = priced.some(
      (l) => !l.covered || l.copayPercent !== null || compare(l.price, l.list) !== 0,
    );
    const above = insurer.approvalAbove?.toFixed() ?? null;
    const large = above !== null && !isZero(bill.billed) && compare(bill.billed, above) >= 0;
    // Supplies are never asked for one by one.
    const askable = priced.filter((l) => l.covered && l.kind !== 'supply');
    let missing = isZero(bill.billed)
      ? 0
      : askable.filter((l) => !l.approval && (l.needsApproval || large)).length;
    if (large && !askable.length && !inForce.length) missing = 1;

    // The insurer's part of each line, to see what each approval is asked to carry.
    const weights = priced.map((l) =>
      l.covered
        ? mul(l.price, String(l.copayPercent ?? p.copayPercent ?? insurer.copayPercent))
        : '0',
    );
    const shares = isZero(bill.share)
      ? priced.map(() => '0')
      : allocate(bill.share, weights, currencyDecimals(currency));
    const primary = priced.find((l) => l.approval)?.approval ?? (large ? inForce[0]?.id : null);
    const carried = new Map<string, string>();
    priced.forEach((l, i) => {
      const id = l.approval ?? (large ? primary : null);
      if (!id || !l.covered) return;
      carried.set(id, add(carried.get(id) ?? '0', sub(l.price, shares[i]!)));
    });
    let exceeded: { approved: string; amount: string } | null = null;
    const used = await tx.clinicApprovalUse.findMany({
      where: { approvalId: { in: [...carried.keys()] } },
    });
    const live = await liveInvoices(
      tx,
      used.map((u) => u.invoiceId),
    );
    for (const [id, part] of carried) {
      const limit = approvals.find((a) => a.id === id)!.approvedAmount?.toFixed() ?? null;
      if (limit === null) continue;
      const before = used.filter((u) => u.approvalId === id && live.has(u.invoiceId));
      const amount = add(part, ...before.map((u) => u.amount.toFixed()));
      if (compare(amount, limit) > 0) exceeded = { approved: limit, amount };
    }

    return {
      none:
        !isZero(bill.billed) || (bill.uncoveredCount === 0 && !isZero(bill.covered))
          ? null
          : bill.uncoveredCount === priced.length
            ? ('NOT_COVERED' as const)
            : ('NOTHING_TO_CLAIM' as const),
      insurer,
      memberNo: p.memberNo,
      ...bill,
      changed,
      uncoveredKeys: new Set(priced.filter((l) => !l.covered).map((l) => l.key)),
      // Who pays what of each line, for the invoices' split.
      parts: priced.map((l, i) => {
        const rest = l.covered ? sub(l.price, shares[i]!) : '0';
        return {
          key: l.key,
          kind: l.kind,
          patient: l.covered ? shares[i]! : l.list,
          insurer: compare(rest, '0') > 0 ? rest : '0',
        };
      }),
      approvalNo: approvals.find((a) => carried.has(a.id) && a.approvalNo)?.approvalNo ?? null,
      uses: [...carried].map(([approvalId, amount]) => ({ approvalId, amount })),
      missing,
      exceeded,
      emergency: Boolean(who.emergency),
    };
  }

  /** Refuses what waits for an approval. How many lines, never which. */
  enforce(cover: Covered): void {
    if (cover.emergency) return;
    if (cover.missing) {
      throw new ConflictException({ code: 'APPROVAL_REQUIRED', count: cover.missing });
    }
    if (cover.exceeded) {
      throw new ConflictException({ code: 'APPROVAL_EXCEEDED', ...cover.exceeded });
    }
  }

  async recordUses(tx: TenantTx, tenantId: string, cover: Covered, invoiceId: string) {
    if (!cover.uses.length) return;
    await tx.clinicApprovalUse.createMany({
      data: cover.uses.map((u) => ({ ...u, tenantId, invoiceId })),
    });
  }

  /** A claim sent again keeps what it was billed under. */
  async moveUses(tx: TenantTx, tenantId: string, from: string, to: string) {
    const rows = await tx.clinicApprovalUse.findMany({ where: { invoiceId: from } });
    if (!rows.length) return;
    await tx.clinicApprovalUse.createMany({
      data: rows.map((r) => ({
        tenantId,
        approvalId: r.approvalId,
        invoiceId: to,
        amount: r.amount,
      })),
    });
  }
}

/** The breakdown a desk is shown: figures and counts, never a name. */
export const billView = (c: Covered) => ({
  contract: c.changed || c.missing > 0 || c.exceeded !== null,
  covered: c.covered,
  uncovered: c.uncovered,
  uncoveredCount: c.uncoveredCount,
  share: c.share,
  patient: c.patient,
  billed: c.billed,
  approval: { missing: c.missing, exceeded: c.exceeded, emergency: c.emergency },
});
