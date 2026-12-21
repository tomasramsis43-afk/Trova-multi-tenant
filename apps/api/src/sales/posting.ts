import { ConflictException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';

export async function controlAccount(
  tx: TenantTx,
  controlKind: 'ar' | 'ap' | 'vat_input' | 'vat_output' | 'inventory',
): Promise<string> {
  const a = await tx.account.findFirst({
    where: { controlKind, isPostable: true, isActive: true },
    select: { id: true },
    orderBy: { code: 'asc' },
  });
  if (!a) throw new ConflictException({ code: 'CONTROL_ACCOUNT_MISSING', controlKind });
  return a.id;
}

/** Gapless, like journal numbers: the counter row is locked and rolls back with the transaction. */
export async function nextSalesNumber(
  tx: TenantTx,
  tenantId: string,
  branchId: string,
  branchCode: string,
  prefix: 'INV' | 'CRN' | 'RCV' | 'QUO' | 'SO' | 'PINV' | 'PAY' | 'PRET',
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
