import { BadRequestException, Injectable } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { findOrCreate, templateAccount, usable } from '../accounting/template-accounts.js';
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
      out[r.field] = await findOrCreate(tx, ctx.tenantId, r.code, r.type);
    }
    await this.save(tx, ctx, out);
    return this.get(tx, ctx.tenantId);
  }
}
