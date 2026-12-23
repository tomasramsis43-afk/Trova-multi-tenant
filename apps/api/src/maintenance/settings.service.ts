import { BadRequestException, Injectable } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { findOrCreate, templateAccount, usable } from '../accounting/template-accounts.js';
import { audit, type Ctx } from './common.js';

const PARTS = { code: '5112', type: 'expense' } as const;

/** The one account maintenance posts to: what spare parts are expensed to. */
@Injectable()
export class MaintSettingsService {
  async get(tx: TenantTx, tenantId: string) {
    const row = await tx.maintSettings.findUnique({ where: { tenantId } });
    if (row) return { saved: true, partsAccountId: row.partsAccountId };
    const { id } = await templateAccount(tx, PARTS.code, PARTS.type);
    return { saved: false, partsAccountId: id };
  }

  async save(tx: TenantTx, ctx: Ctx, input: { partsAccountId: string | null }): Promise<void> {
    const id = input.partsAccountId;
    if (id && !(await tx.account.count({ where: { id, ...usable(PARTS.type) } }))) {
      throw new BadRequestException({ code: 'ACCOUNT_INVALID', account: 'partsAccountId' });
    }
    await tx.maintSettings.upsert({
      where: { tenantId: ctx.tenantId },
      create: { tenantId: ctx.tenantId, ...input },
      update: input,
    });
    await audit(tx, ctx, 'settings.update', 'tenant', ctx.tenantId, input);
  }

  /** Keeps what is already saved and works; finds or creates it otherwise. */
  async createSuggested(tx: TenantTx, ctx: Ctx) {
    const saved = await tx.maintSettings.findUnique({ where: { tenantId: ctx.tenantId } });
    let id = saved?.partsAccountId ?? null;
    if (!id || !(await tx.account.count({ where: { id, ...usable(PARTS.type) } }))) {
      id = await findOrCreate(tx, ctx.tenantId, PARTS.code, PARTS.type);
    }
    await this.save(tx, ctx, { partsAccountId: id });
    return this.get(tx, ctx.tenantId);
  }
}
