import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { chartTemplate } from '../accounting/chart-template.js';
import { audit, type Ctx } from './common.js';

export interface MfgAccounts {
  wipAccountId: string | null;
  absorbedAccountId: string | null;
  varianceAccountId: string | null;
}

const ROLES = [
  { field: 'wipAccountId', type: 'asset', code: '1108' },
  { field: 'absorbedAccountId', type: 'expense', code: '5110' },
  { field: 'varianceAccountId', type: 'expense', code: '5111' },
] as const;

const usable = (type: 'asset' | 'expense') => ({
  type,
  isPostable: true,
  isActive: true,
  controlKind: null,
});

/**
 * The account the chart template means by a code. The name must match too: a company may have
 * given the code to something else of the same type, such as a bank.
 */
async function templateAccount(tx: TenantTx, code: string, type: 'asset' | 'expense') {
  // The three are the same for every country.
  const { nameAr, nameEn, parent } = chartTemplate('').find((a) => a.code === code)!;
  const found = await tx.account.findFirst({
    where: { code, ...usable(type), OR: [{ nameAr }, { nameEn }] },
    select: { id: true },
  });
  return { id: found?.id ?? null, nameAr, nameEn, parent };
}

/** The three accounts manufacturing posts to, next to the control accounts it shares. */
@Injectable()
export class MfgSettingsService {
  async get(tx: TenantTx, tenantId: string): Promise<MfgAccounts & { saved: boolean }> {
    const row = await tx.mfgSettings.findUnique({ where: { tenantId } });
    if (row) {
      const { wipAccountId, absorbedAccountId, varianceAccountId } = row;
      return { saved: true, wipAccountId, absorbedAccountId, varianceAccountId };
    }
    const out: MfgAccounts = {
      wipAccountId: null,
      absorbedAccountId: null,
      varianceAccountId: null,
    };
    for (const r of ROLES) {
      out[r.field] = (await templateAccount(tx, r.code, r.type)).id;
    }
    return { saved: false, ...out };
  }

  async save(tx: TenantTx, ctx: Ctx, input: MfgAccounts): Promise<void> {
    for (const r of ROLES) {
      const id = input[r.field];
      if (id && !(await tx.account.count({ where: { id, ...usable(r.type) } }))) {
        throw new BadRequestException({ code: 'ACCOUNT_INVALID', account: r.field });
      }
    }
    await tx.mfgSettings.upsert({
      where: { tenantId: ctx.tenantId },
      create: { tenantId: ctx.tenantId, ...input },
      update: input,
    });
    await audit(tx, ctx, 'settings.update', 'tenant', ctx.tenantId, input);
  }

  /** Keeps what is already saved and works; finds or creates the rest. */
  async createSuggested(tx: TenantTx, ctx: Ctx) {
    const saved = await tx.mfgSettings.findUnique({ where: { tenantId: ctx.tenantId } });
    const out: MfgAccounts = {
      wipAccountId: saved?.wipAccountId ?? null,
      absorbedAccountId: saved?.absorbedAccountId ?? null,
      varianceAccountId: saved?.varianceAccountId ?? null,
    };
    for (const r of ROLES) {
      const id = out[r.field];
      if (id && (await tx.account.count({ where: { id, ...usable(r.type) } }))) continue;
      out[r.field] = await this.findOrCreate(tx, ctx.tenantId, r.code, r.type);
    }
    await this.save(tx, ctx, out);
    return this.get(tx, ctx.tenantId);
  }

  private async findOrCreate(
    tx: TenantTx,
    tenantId: string,
    code: string,
    type: 'asset' | 'expense',
  ): Promise<string> {
    const template = await templateAccount(tx, code, type);
    if (template.id) return template.id;
    const group = await tx.account.findFirst({
      where: { code: template.parent, type, isPostable: false },
      select: { id: true },
    });
    if (!group)
      throw new ConflictException({ code: 'CHART_GROUP_MISSING', group: template.parent });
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
}
