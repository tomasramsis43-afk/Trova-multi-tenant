import { ConflictException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { chartTemplate } from './chart-template.js';

export type TemplateType = 'asset' | 'liability' | 'equity' | 'expense' | 'revenue';

/** What an app's own account must be to be posted to. */
export const usable = (type: TemplateType) => ({
  type,
  isPostable: true,
  isActive: true,
  controlKind: null,
});

/**
 * The account the chart template means by a code. The name must match too: a company may have
 * given the code to something else of the same type, such as a bank.
 */
export async function templateAccount(tx: TenantTx, code: string, type: TemplateType) {
  // Only for accounts that are the same in every country.
  const { nameAr, nameEn, parent } = chartTemplate('').find((a) => a.code === code)!;
  const found = await tx.account.findFirst({
    where: { code, ...usable(type), OR: [{ nameAr }, { nameEn }] },
    select: { id: true },
  });
  return { id: found?.id ?? null, nameAr, nameEn, parent };
}

/** The template's account, or a new one under its group with the first free code from it. */
export async function findOrCreate(
  tx: TenantTx,
  tenantId: string,
  code: string,
  type: TemplateType,
): Promise<string> {
  const template = await templateAccount(tx, code, type);
  if (template.id) return template.id;
  const group = await tx.account.findFirst({
    where: { code: template.parent, type, isPostable: false },
    select: { id: true },
  });
  if (!group) throw new ConflictException({ code: 'CHART_GROUP_MISSING', group: template.parent });
  for (let n = 0; n <= 20; n += 1) {
    const next = String(Number(code) + n);
    if (await tx.account.count({ where: { code: next } })) continue;
    const a = await tx.account.create({
      data: {
        tenantId,
        code: next,
        nameAr: template.nameAr,
        nameEn: template.nameEn,
        type,
        parentId: group.id,
      },
      select: { id: true },
    });
    return a.id;
  }
  throw new ConflictException({ code: 'ACCOUNT_CODE_TAKEN', from: code });
}
