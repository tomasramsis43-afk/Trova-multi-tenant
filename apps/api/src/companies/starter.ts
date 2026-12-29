import { BadRequestException, ConflictException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { toDate } from '../accounting/dates.js';
import { createChart, createFiscalYear, lockSetup } from '../accounting/setup.js';
import { templateAccount } from '../accounting/template-accounts.js';
import { writeAudit } from '../common/audit.js';
import { MaintSettingsService } from '../maintenance/settings.service.js';
import { MfgSettingsService } from '../manufacturing/settings.service.js';
import { today } from '../projects/projects.service.js';

export type StarterKey =
  | 'chart'
  | 'year'
  | 'sales_accounts'
  | 'purchase_account'
  | 'tax'
  | 'warehouse'
  | 'service_item'
  | 'cash_customer'
  | 'cash_difference'
  | 'mfg_accounts'
  | 'maint_account';

export interface StarterResult {
  created: StarterKey[];
  /** Wanted but not made: the person has to set these up by hand. */
  missing: StarterKey[];
}

/** The standard VAT code of each country a company can be opened in. */
const STANDARD_TAX: Record<string, { code: string; rate: string }> = {
  SA: { code: 'S15', rate: '15' },
  EG: { code: 'S14', rate: '14' },
};

export const SERVICE_SKU = 'SVC-WORKS';
/** The walk-in customer a till sells to. */
export const CASH_CUSTOMER_CODE = 'CASH';

/** The starter is some sixty writes in a row: more than the default allows a slow database. */
export const STARTER_TX = { timeout: 30_000 };

/**
 * What a company needs to write an invoice without visiting the settings. Only what is missing is
 * added, for the modules that are on: nothing already there is changed or doubled, so it is safe
 * to run again, and on a company that set itself up by hand.
 */
export async function ensureStarter(
  tx: TenantTx,
  { tenantId, userId }: { tenantId: string; userId: string },
  {
    mayAddCustomer = true,
    maySetUpProduction = true,
    maySetUpMaintenance = true,
    maySetUpPos = true,
  }: {
    mayAddCustomer?: boolean;
    maySetUpProduction?: boolean;
    maySetUpMaintenance?: boolean;
    maySetUpPos?: boolean;
  } = {},
): Promise<StarterResult> {
  await lockSetup(tx, tenantId);
  const created: StarterKey[] = [];
  const missing: StarterKey[] = [];
  const modules = new Set(
    (await tx.tenantModule.findMany({ select: { moduleKey: true } })).map((m) => m.moduleKey),
  );
  const { countryCode } = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { countryCode: true },
  });

  if (modules.has('accounting')) {
    const noAccounts = (await tx.account.count()) === 0;
    if (noAccounts) {
      await createChart(tx, tenantId);
      created.push('chart');
    }
    if ((await tx.fiscalYear.count()) === 0) {
      // A company with its own chart may run a year that does not start in January: ask.
      if (noAccounts) {
        const [year, month] = (await today(tx, tenantId)).split('-').map(Number) as [
          number,
          number,
        ];
        await createFiscalYear(tx, tenantId, toDate(`${year}-01-01`));
        // Opened near the end of a year: the next one too, or nothing posts within weeks.
        if (month >= 10) await createFiscalYear(tx, tenantId, toDate(`${year + 1}-01-01`));
        created.push('year');
      } else missing.push('year');
    }
  }

  if (modules.has('sales') && !(await tx.salesSettings.count({ where: { tenantId } }))) {
    const revenueAccountId = (await templateAccount(tx, '4101', 'revenue')).id;
    const returnsAccountId = (await templateAccount(tx, '4102', 'revenue')).id;
    const cogsAccountId = (await templateAccount(tx, '5101', 'expense')).id;
    if (revenueAccountId && returnsAccountId && cogsAccountId) {
      await tx.salesSettings.create({
        data: { tenantId, revenueAccountId, returnsAccountId, cogsAccountId },
        select: { tenantId: true },
      });
      created.push('sales_accounts');
    } else missing.push('sales_accounts');
  }

  if (modules.has('purchases') && !(await tx.purchaseSettings.count({ where: { tenantId } }))) {
    const expenseAccountId = (await templateAccount(tx, '5101', 'expense')).id;
    if (expenseAccountId) {
      await tx.purchaseSettings.create({
        data: { tenantId, expenseAccountId },
        select: { tenantId: true },
      });
      created.push('purchase_account');
    } else missing.push('purchase_account');
  }

  if (modules.has('sales') || modules.has('purchases')) {
    const codes = await tx.taxCode.findMany({
      select: { code: true, rate: true, category: true, isActive: true },
    });
    const live = codes.filter((c) => c.isActive);
    const standard = STANDARD_TAX[countryCode];
    const wanted: {
      code: string;
      nameAr: string;
      nameEn: string;
      rate: string;
      category: string;
    }[] = [];
    if (!live.some((c) => c.category === 'S')) {
      if (standard) {
        wanted.push({
          code: standard.code,
          nameAr: `ضريبة القيمة المضافة ${standard.rate}%`,
          nameEn: `VAT ${standard.rate}%`,
          rate: standard.rate,
          category: 'S',
        });
      } else missing.push('tax');
    }
    // What a company that is not registered for VAT bills with. Out of scope takes no exemption
    // code: the e-invoice supplies its own.
    if (!live.some((c) => c.rate.isZero())) {
      wanted.push({
        code: 'O0',
        nameAr: 'خارج نطاق الضريبة',
        nameEn: 'Out of scope',
        rate: '0',
        category: 'O',
      });
    }
    // One at a time: their ids keep the order they were made in.
    let made = false;
    for (const data of wanted) {
      // The code may be held by a switched-off or different one, which stays as it is.
      if (codes.some((c) => c.code === data.code)) {
        if (!missing.includes('tax')) missing.push('tax');
        continue;
      }
      await tx.taxCode.create({ data: { tenantId, ...data }, select: { id: true } });
      made = true;
    }
    if (made) created.push('tax');
  }

  if (modules.has('inventory')) {
    if (!(await tx.warehouse.count({ where: { isActive: true } }))) {
      const branch = await tx.branch.findFirst({
        where: { isActive: true },
        select: { id: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      const taken = await tx.warehouse.count({ where: { code: 'MAIN' } });
      if (branch && !taken) {
        await tx.warehouse.create({
          data: {
            tenantId,
            branchId: branch.id,
            code: 'MAIN',
            nameAr: 'المستودع الرئيسي',
            nameEn: 'Main store',
          },
          select: { id: true },
        });
        created.push('warehouse');
      } else missing.push('warehouse');
    }
    if (!(await tx.item.count({ where: { isStocked: false, isActive: true } }))) {
      // The code may be held by a stocked or switched-off item, which stays as it is.
      if (await tx.item.count({ where: { sku: SERVICE_SKU } })) missing.push('service_item');
      else {
        await tx.item.create({
          data: {
            tenantId,
            sku: SERVICE_SKU,
            nameAr: 'أعمال وخدمات',
            nameEn: 'Works and services',
            baseUnit: 'قطعة',
            isStocked: false,
          },
          select: { id: true },
        });
        created.push('service_item');
      }
    }
  }

  // A till cannot be registered without a walk-in customer. One with a till already has its own.
  if (modules.has('pos') && modules.has('sales') && !(await tx.posDevice.count())) {
    const held = await tx.customer.findFirst({
      where: { code: CASH_CUSTOMER_CODE },
      select: { isActive: true, creditLimit: true },
    });
    if (held) {
      // A switched-off customer, or one with a credit limit, cannot be the till's.
      if (!held.isActive || held.creditLimit) missing.push('cash_customer');
    } else if (mayAddCustomer) {
      await tx.customer.create({
        data: { tenantId, code: CASH_CUSTOMER_CODE, nameAr: 'عميل نقدي', nameEn: 'Cash customer' },
        select: { id: true },
      });
      created.push('cash_customer');
    } else missing.push('cash_customer');
  }

  // Where a drawer that is short or over is booked. Without it the difference stays out of the
  // books until someone finds the setting.
  if (
    modules.has('pos') &&
    modules.has('accounting') &&
    !(await tx.posSettings.count({ where: { tenantId } }))
  ) {
    const account = maySetUpPos ? await templateAccount(tx, '5108', 'expense') : null;
    const cashDifferenceAccountId = account?.id;
    if (cashDifferenceAccountId) {
      await tx.posSettings.create({
        data: { tenantId, cashDifferenceAccountId },
        select: { tenantId: true },
      });
      created.push('cash_difference');
    } else missing.push('cash_difference');
  }

  // The accounts production posts to: without them no order can start.
  if (
    modules.has('manufacturing') &&
    modules.has('accounting') &&
    !(await tx.mfgSettings.count({ where: { tenantId } }))
  ) {
    if (maySetUpProduction && (await tx.account.count())) {
      try {
        await new MfgSettingsService().createSuggested(tx, { tenantId, userId });
        created.push('mfg_accounts');
      } catch (err) {
        // A company with its own chart may lack the group to put them under.
        if (!(err instanceof ConflictException)) throw err;
        missing.push('mfg_accounts');
      }
    } else missing.push('mfg_accounts');
  }

  // What spare parts are expensed to: without it no part can be issued to an order.
  if (
    modules.has('maintenance') &&
    modules.has('inventory') &&
    modules.has('accounting') &&
    !(await tx.maintSettings.count({ where: { tenantId } }))
  ) {
    if (maySetUpMaintenance && (await tx.account.count())) {
      try {
        await new MaintSettingsService().createSuggested(tx, { tenantId, userId });
        created.push('maint_account');
      } catch (err) {
        // A company with its own chart may lack the group to put it under.
        if (!(err instanceof ConflictException || err instanceof BadRequestException)) throw err;
        missing.push('maint_account');
      }
    } else missing.push('maint_account');
  }

  if (created.length) {
    await writeAudit(tx, {
      tenantId,
      actorId: userId,
      action: 'company.starter',
      entity: 'tenant',
      entityId: tenantId,
      after: { created, missing },
    });
  }
  return { created, missing };
}
