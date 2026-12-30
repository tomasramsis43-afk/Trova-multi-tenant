import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { compare, roundToCurrency } from '@trova/money';
import { findOrCreate } from '../accounting/template-accounts.js';
import { liveInvoices } from '../projects/billed.js';
import { inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { writeAudit } from '../common/audit.js';
import type { Ctx } from '../restaurant/common.js';

/** Money collected for a property's owner, until it is paid to them. */
export const OWNER_FUNDS = '2115';
export const TENANT_DEPOSITS = '2116';

/** The company's settings row, locked so that whatever is made on first use is made once. */
export async function lockSettings(tx: TenantTx, tenantId: string) {
  await tx.$executeRaw`
    INSERT INTO re_settings (tenant_id) VALUES (${tenantId}::uuid) ON CONFLICT DO NOTHING`;
  await tx.$executeRaw`SELECT 1 FROM re_settings WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`;
  return tx.reSettings.findUniqueOrThrow({ where: { tenantId } });
}

async function keptAccount(
  tx: TenantTx,
  tenantId: string,
  field: 'ownerFundsAccountId' | 'depositsAccountId',
  code: string,
): Promise<string> {
  const settings = await lockSettings(tx, tenantId);
  const kept = settings[field];
  if (kept) return kept;
  const id = await findOrCreate(tx, tenantId, code, 'liability');
  await tx.reSettings.update({
    where: { tenantId },
    data: { [field]: id },
    select: { tenantId: true },
  });
  return id;
}

export const ownerFunds = (tx: TenantTx, tenantId: string) =>
  keptAccount(tx, tenantId, 'ownerFundsAccountId', OWNER_FUNDS);
export const tenantDeposits = (tx: TenantTx, tenantId: string) =>
  keptAccount(tx, tenantId, 'depositsAccountId', TENANT_DEPOSITS);

export function audit(
  tx: TenantTx,
  ctx: Ctx,
  action: string,
  entity: string,
  entityId: string,
  after: object,
): Promise<void> {
  return writeAudit(tx, {
    tenantId: ctx.tenantId,
    actorId: ctx.userId,
    action: `realestate.${action}`,
    entity,
    entityId,
    after,
  });
}

/** A property or contract of a branch outside the scope answers like one that does not exist. */
export function requireBranch(scope: BranchScope, branchId: string, code: string): void {
  if (!inBranchScope(scope, branchId)) throw new NotFoundException({ code });
}

/** One writer at a time for an owner's money. */
export async function lockOwner(tx: TenantTx, id: string) {
  await tx.$executeRaw`SELECT 1 FROM re_owners WHERE id = ${id}::uuid FOR UPDATE`;
  const owner = await tx.reOwner.findUnique({ where: { id } });
  if (!owner) throw new NotFoundException({ code: 'OWNER_NOT_FOUND' });
  return owner;
}

/** One writer at a time for a contract's money. */
export async function lockLease(tx: TenantTx, scope: BranchScope, id: string) {
  await tx.$executeRaw`SELECT 1 FROM re_leases WHERE id = ${id}::uuid FOR UPDATE`;
  const lease = await tx.reLease.findUnique({ where: { id } });
  if (!lease) throw new NotFoundException({ code: 'LEASE_NOT_FOUND' });
  requireBranch(scope, lease.branchId, 'LEASE_NOT_FOUND');
  return lease;
}

/** Time after a contract ended that nothing was billed or collected for is not owed. */
export function voided(
  lease: { status: string; endedOn: Date | null },
  row: { periodFrom: Date | null },
  money: { paid: string; invoiceId: string | null },
): boolean {
  return (
    lease.status === 'ended' &&
    !!lease.endedOn &&
    !!row.periodFrom &&
    row.periodFrom > lease.endedOn &&
    !money.invoiceId &&
    Number(money.paid) === 0
  );
}

/** The ledger keeps the currency's decimals, so money with more would differ from the statement. */
export async function requireExact(tx: TenantTx, amount: string): Promise<void> {
  const { baseCurrency } = await tx.tenant.findFirstOrThrow({ select: { baseCurrency: true } });
  if (compare(amount, roundToCurrency(amount, baseCurrency)) !== 0) {
    throw new BadRequestException({ code: 'AMOUNT_INVALID' });
  }
}

/** The units among these that are sold: a sale whose invoice still stands. */
export async function soldUnits(tx: TenantTx, unitIds: string[]): Promise<Map<string, string>> {
  const sales = await tx.reSale.findMany({
    where: { unitId: { in: unitIds } },
    select: { id: true, unitId: true, invoiceId: true },
  });
  const live = await liveInvoices(
    tx,
    sales.map((s) => s.invoiceId),
  );
  return new Map(sales.filter((s) => live.has(s.invoiceId)).map((s) => [s.unitId, s.id]));
}

/** A charge beside the rent on a contract: a penalty, a repair or a utility bill. */
export async function addCharge(
  tx: TenantTx,
  tenantId: string,
  lease: { id: string; branchId: string; customerId: string },
  input: { amount: string; dueDate: Date; note: string },
): Promise<string> {
  const last = await tx.installment.aggregate({
    where: { source: 'lease', sourceId: lease.id },
    _max: { seq: true },
  });
  const row = await tx.installment.create({
    data: {
      tenantId,
      branchId: lease.branchId,
      source: 'lease',
      sourceId: lease.id,
      customerId: lease.customerId,
      seq: (last._max.seq ?? 0) + 1,
      ...input,
    },
    select: { id: true },
  });
  return row.id;
}

export function requireActive(lease: { status: string }): void {
  if (lease.status !== 'active') throw new ConflictException({ code: 'LEASE_ENDED' });
}
