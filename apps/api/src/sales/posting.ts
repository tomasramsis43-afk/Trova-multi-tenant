import { ConflictException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { compare, isZero, roundToCurrency, sub } from '@trova/money';
import type { LineInput } from '../accounting/journal.service.js';

export async function controlAccount(
  tx: TenantTx,
  controlKind: 'ar' | 'ap' | 'vat_input' | 'vat_output' | 'inventory' | 'grni',
): Promise<string> {
  const a = await tx.account.findFirst({
    where: { controlKind, isPostable: true, isActive: true },
    select: { id: true },
    orderBy: { code: 'asc' },
  });
  if (!a) throw new ConflictException({ code: 'CONTROL_ACCOUNT_MISSING', controlKind });
  return a.id;
}

/**
 * Journal lines for MoveResult.costAdjustment: stock sold before it was received turned out to
 * cost more (or less) than estimated, so the difference moves from inventory to cost of sales.
 */
export async function costAdjustmentLines(
  tx: TenantTx,
  tenantId: string,
  amount: string,
  currency: string,
): Promise<LineInput[]> {
  const value = roundToCurrency(amount, currency);
  if (isZero(value)) return [];
  const settings = await tx.salesSettings.findUnique({
    where: { tenantId },
    select: { cogsAccountId: true },
  });
  if (!settings) throw new ConflictException({ code: 'SALES_SETTINGS_MISSING' });
  const inventory = await controlAccount(tx, 'inventory');
  const description = 'Cost of stock sold before receipt';
  return compare(value, '0') > 0
    ? [
        { accountId: settings.cogsAccountId, debit: value, description },
        { accountId: inventory, credit: value, description },
      ]
    : [
        { accountId: inventory, debit: sub('0', value), description },
        { accountId: settings.cogsAccountId, credit: sub('0', value), description },
      ];
}

/** Gapless, like journal numbers: the counter row is locked and rolls back with the transaction. */
export async function nextSalesNumber(
  tx: TenantTx,
  tenantId: string,
  branchId: string,
  branchCode: string,
  prefix:
    | 'INV'
    | 'DBN'
    | 'CRN'
    | 'RCV'
    | 'RFD'
    | 'QUO'
    | 'SO'
    | 'PO'
    | 'GRN'
    | 'PINV'
    | 'PAY'
    | 'PRET'
    | 'PAYR'
    | 'RQ'
    | 'MO'
    | 'MNT'
    | 'TRF'
    | 'LSE'
    | 'RCL'
    | 'USL'
    | 'RSV'
    | 'ENR'
    | 'TRP'
    | 'TRC'
    | 'RNT'
    | 'ADV'
    | 'ADC'
    | 'MCT',
  year: number,
): Promise<string> {
  await tx.$executeRaw`
    INSERT INTO number_sequences (tenant_id, branch_id, doc_type, fiscal_year, prefix, next_value)
    VALUES (${tenantId}::uuid, ${branchId}::uuid, ${prefix}, ${year}, ${prefix}, 1)
    ON CONFLICT DO NOTHING`;
  const rows = await tx.$queryRaw<{ n: number }[]>`
    UPDATE number_sequences SET next_value = next_value + 1
     WHERE tenant_id = ${tenantId}::uuid AND branch_id = ${branchId}::uuid
       AND doc_type = ${prefix} AND fiscal_year = ${year}
    RETURNING next_value - 1 AS n`;
  return `${prefix}-${branchCode}-${year}-${String(rows[0]!.n).padStart(6, '0')}`;
}
