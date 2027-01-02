import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { add, compare, isZero, mul, round, roundToCurrency, sub } from '@trova/money';
import { z } from 'zod';
import { AccountBody } from '../accounting/accounting.controller.js';
import { fmt, toDate } from '../accounting/dates.js';
import { yearWouldOpen } from '../accounting/setup.js';
import { JournalService, type LineInput } from '../accounting/journal.service.js';
import { writeAudit } from '../common/audit.js';
import { AssetBody } from '../fixed-assets/fixed-assets.controller.js';
import { monthStart } from '../fixed-assets/fixed-assets.service.js';
import { LeadFields } from '../crm/crm.controller.js';
import { CrmService } from '../crm/crm.service.js';
import { companyCountry, lockPayroll } from '../hr/employee.service.js';
import { EmployeeBody } from '../hr/employees.controller.js';
import { PayBody, SalaryBody } from '../hr/payroll.controller.js';
import { ItemBody } from '../inventory/inventory.schemas.js';
import { lockBarcodes } from '../inventory/items.service.js';
import { bothPrices, priceBeforeTax } from '../inventory/item-price.js';
import {
  StockAdjustmentService,
  type AdjustmentLineInput,
} from '../inventory/stock-adjustment.service.js';
import { SupplierBody } from '../purchases/suppliers.controller.js';
import { CustomerBody } from '../sales/sales-master.controller.js';
import * as n from './normalize.js';
import { loginName } from '../auth/staff.js';

export interface ImportRow {
  /** The row's number in the user's file, so an error points at what they see. */
  row: number;
  values: Record<string, string>;
}

export interface ImportOptions {
  /** Check everything and write nothing. */
  dryRun: boolean;
  fileName?: string;
}

export interface MasterOptions extends ImportOptions {
  /** Rows whose code is already in the company are left alone instead of refused. */
  skipExisting: boolean;
}

export interface AssetOptions extends MasterOptions {
  /** The first day on Trova: depreciation carries on from its month. */
  date: string;
}

export interface OpeningOptions extends ImportOptions {
  date: string;
  offsetAccountId?: string;
}

export interface RowError {
  row: number;
  field: string | null;
  code: string;
}

export interface ImportResult {
  total: number;
  /** Rows written, or that would be written. */
  ready: number;
  skipped: number;
  errorCount: number;
  /** The first errors only; errorCount has them all. */
  errors: RowError[];
  /** Drafts made by an opening import. */
  documents: string[];
  totals?: Record<string, string>;
}

interface Ctx {
  tenantId: string;
  userId: string;
}

type Values = Record<string, string>;

const AssetRow = AssetBody.pick({
  code: true,
  name: true,
  acquisitionDate: true,
  cost: true,
  salvageValue: true,
  openingAccumulated: true,
  openingMonths: true,
});
const MAX_LIFE_MONTHS = 1200;

const SALARY_COLUMNS = ['basic', 'housing', 'transport', 'other'] as const;
const BANK_COLUMNS = ['payMethod', 'bankName', 'iban', 'insuranceScheme', 'insuredWage'] as const;
/** The employee columns that only payroll permissions may write. */
export const PAY_COLUMNS: readonly string[] = [...SALARY_COLUMNS, ...BANK_COLUMNS];
const EmployeeRow = EmployeeBody.omit({ branchId: true, costCenterId: true });

const CONTRACT = n.wordList<'open' | 'fixed'>([
  ['open', ['open', 'غير محدد', 'غير محدد المدة', 'مفتوح']],
  ['fixed', ['fixed', 'محدد', 'محدد المدة']],
]);
const PAY_METHOD = n.wordList<'bank' | 'cash'>([
  ['bank', ['bank', 'تحويل', 'تحويل بنكي', 'بنك']],
  ['cash', ['cash', 'نقدا', 'نقدًا', 'نقدي', 'كاش']],
]);
const SCHEME = n.wordList<'none' | 'sa_old' | 'sa_new' | 'sa_expat' | 'eg'>([
  ['none', ['none', 'غير مشترك', 'بدون']],
  ['sa_old', ['sa_old', 'سعودي قديم']],
  ['sa_new', ['sa_new', 'سعودي جديد']],
  ['sa_expat', ['sa_expat', 'غير سعودي', 'وافد']],
  ['eg', ['eg', 'مصري', 'التأمينات المصرية']],
]);

const MAX_ERRORS_SHOWN = 200;
const WRITE_CHUNK = 1000;
/** Posting one stock line takes several queries; small documents stay well inside the time limit. */
const STOCK_LINES_PER_DOC = 200;

const YES_NO = n.wordList<boolean>([
  [true, ['نعم', 'yes', 'y', 'true', '1', 'صح']],
  [false, ['لا', 'no', 'n', 'false', '0', 'خطأ']],
]);
const STOCKED = new Map([
  ...YES_NO,
  ...n.wordList<boolean>([
    [true, ['مخزني', 'مخزون', 'منتج', 'سلعة', 'product', 'stock', 'stocked', 'goods', 'مادة خام']],
    [false, ['خدمة', 'خدمي', 'غير مخزني', 'service', 'non stock', 'مصروف', 'expense']],
  ]),
]);
const TRACKING = n.wordList<'none' | 'batch' | 'serial'>([
  ['none', ['none', 'no', 'لا', 'بدون', 'بدون تتبع']],
  ['batch', ['batch', 'lot', 'تشغيلة', 'تشغيلات', 'دفعة', 'دفعات']],
  ['serial', ['serial', 'رقم تسلسلي', 'أرقام تسلسلية', 'تسلسلي']],
]);
const ACCOUNT_TYPE = n.wordList<'asset' | 'liability' | 'equity' | 'revenue' | 'expense'>([
  ['asset', ['asset', 'assets', 'أصل', 'أصول', 'الأصول', 'موجودات']],
  [
    'liability',
    ['liability', 'liabilities', 'التزام', 'التزامات', 'الالتزامات', 'خصوم', 'الخصوم', 'مطلوبات'],
  ],
  ['equity', ['equity', 'حقوق ملكية', 'حقوق الملكية']],
  ['revenue', ['revenue', 'revenues', 'income', 'إيراد', 'إيرادات', 'الإيرادات']],
  ['expense', ['expense', 'expenses', 'مصروف', 'مصروفات', 'المصروفات', 'تكاليف']],
]);

const LeadRow = z.strictObject(LeadFields);
const SOURCE = n.wordList<
  'website' | 'referral' | 'phone' | 'social' | 'visit' | 'exhibition' | 'other'
>([
  ['website', ['website', 'الموقع', 'الموقع الإلكتروني']],
  ['referral', ['referral', 'ترشيح', 'توصية', 'إحالة']],
  ['phone', ['phone', 'هاتف', 'تليفون', 'اتصال', 'مكالمة']],
  ['social', ['social', 'social media', 'التواصل الاجتماعي', 'سوشيال ميديا']],
  ['visit', ['visit', 'زيارة']],
  ['exhibition', ['exhibition', 'معرض']],
  ['other', ['other', 'أخرى', 'اخرى']],
]);

/** Collects row errors; a row with any error is not written. */
class Report {
  private readonly all: RowError[] = [];
  private readonly bad = new Set<number>();
  skipped = 0;

  add(row: number, field: string | null, code: string): void {
    this.all.push({ row, field, code });
    this.bad.add(row);
  }

  isBad(row: number): boolean {
    return this.bad.has(row);
  }

  result(total: number, ready: number, extra: Partial<ImportResult> = {}): ImportResult {
    return {
      total,
      ready,
      skipped: this.skipped,
      errorCount: this.all.length,
      errors: [...this.all].sort((a, b) => a.row - b.row).slice(0, MAX_ERRORS_SHOWN),
      documents: [],
      ...extra,
    };
  }
}

/**
 * Import from spreadsheets (docs/INTEGRATIONS.md section 4). The browser reads the file and maps
 * its columns; every check is here. One call is one transaction: all rows are written or none.
 * Opening figures become drafts, so posting keeps its own permission, period and approval rules.
 */
@Injectable()
export class ImportService {
  constructor(
    private readonly journal: JournalService,
    private readonly adjustments: StockAdjustmentService,
    private readonly crm: CrmService,
  ) {}

  // ---------- customers and suppliers ----------

  async customers(
    tx: TenantTx,
    ctx: Ctx,
    rows: ImportRow[],
    opts: MasterOptions,
  ): Promise<ImportResult> {
    await this.lock(tx, ctx);
    const existing = await tx.customer.findMany({ select: { code: true, nameAr: true } });
    const { report, ready } = this.parties(rows, opts, existing, 'C', (v, rep, row) => {
      const creditLimit = this.money(v.creditLimit, 'creditLimit', rep, row);
      return this.check(CustomerBody, { ...this.contact(v, rep, row), creditLimit }, rep, row);
    });
    return this.finish(tx, ctx, 'customers', rows, ready, report, opts, async () => {
      for (const part of chunks(ready)) {
        await tx.customer.createMany({
          data: part.map((c) => ({ tenantId: ctx.tenantId, ...c })),
        });
      }
    });
  }

  async suppliers(
    tx: TenantTx,
    ctx: Ctx,
    rows: ImportRow[],
    opts: MasterOptions,
  ): Promise<ImportResult> {
    await this.lock(tx, ctx);
    const existing = await tx.supplier.findMany({ select: { code: true, nameAr: true } });
    const { report, ready } = this.parties(rows, opts, existing, 'S', (v, rep, row) =>
      this.check(SupplierBody, this.contact(v, rep, row), rep, row),
    );
    return this.finish(tx, ctx, 'suppliers', rows, ready, report, opts, async () => {
      for (const part of chunks(ready)) {
        await tx.supplier.createMany({
          data: part.map((s) => ({ tenantId: ctx.tenantId, ...s })),
        });
      }
    });
  }

  /**
   * Other systems often export customers and suppliers without a code. Those rows get the next
   * free one, and are matched by name so that a second run does not add them twice.
   */
  private parties<T extends { code: string }>(
    rows: ImportRow[],
    opts: MasterOptions,
    existing: { code: string; nameAr: string }[],
    prefix: string,
    build: (values: Values, report: Report, row: number) => T | null,
  ): { report: Report; ready: T[] } {
    const report = new Report();
    const taken = new Set(existing.map((e) => e.code));
    const names = new Set(existing.map((e) => n.fold(e.nameAr)));
    const inFile = new Set(rows.map((r) => n.code(r.values.code)).filter((c) => c !== null));
    const seen = new Set<string>();
    const seenNames = new Set<string>();
    let next = 1;
    const ready: T[] = [];
    for (const { row, values } of rows) {
      let code = n.code(values.code);
      if (code !== null) {
        if (seen.has(code)) {
          report.add(row, 'code', 'DUPLICATE_IN_FILE');
          continue;
        }
        seen.add(code);
        if (taken.has(code)) {
          this.exists(report, opts, row, 'code');
          continue;
        }
      } else {
        const name = n.text(values.nameAr) ?? n.text(values.nameEn);
        if (name !== null) {
          const key = n.fold(name);
          if (seenNames.has(key)) {
            report.add(row, 'nameAr', 'DUPLICATE_IN_FILE');
            continue;
          }
          seenNames.add(key);
          if (names.has(key)) {
            this.exists(report, opts, row, 'nameAr');
            continue;
          }
        }
        do code = `${prefix}-${String(next++).padStart(5, '0')}`;
        while (taken.has(code) || inFile.has(code));
      }
      const built = build({ ...values, code }, report, row);
      if (built) ready.push(built);
    }
    return { report, ready };
  }

  private contact(v: Values, report: Report, row: number) {
    const terms = this.number(v.paymentTermsDays, 'paymentTermsDays', report, row);
    return {
      code: n.code(v.code),
      ...this.names(v),
      vatNumber: n.code(v.vatNumber),
      email: n.text(v.email),
      phone: n.code(v.phone),
      address: n.text(v.address),
      paymentTermsDays: terms === null ? 0 : Number(terms),
    };
  }

  // ---------- opportunities ----------

  /**
   * Opportunities have no code, so a row is the same one as another when its title, phone and
   * email are. A stage is named as the company names it, an owner by email.
   */
  async leads(
    tx: TenantTx,
    ctx: Ctx,
    rows: ImportRow[],
    opts: MasterOptions & { seen: Prisma.CrmLeadWhereInput },
  ): Promise<ImportResult> {
    await this.lock(tx, ctx);
    const report = new Report();
    const stages = await this.crm.stages(tx, ctx.tenantId);
    const stageByName = new Map(stages.map((s) => [n.fold(s.name), s.id]));
    const members = await tx.membership.findMany({
      where: { status: 'active', expiresAt: null },
      select: { userId: true, user: { select: { email: true } } },
    });
    const owners = new Map(members.map((m) => [loginName(m.user.email), m.userId]));
    const key = (l: { title: string | null; phone: string | null; email: string | null }) =>
      [l.title ?? '', l.phone ?? '', l.email ?? ''].map(n.fold).join('|');
    const have = new Set(
      (
        await tx.crmLead.findMany({
          where: { AND: [opts.seen], status: 'open' },
          select: { title: true, phone: true, email: true },
        })
      ).map(key),
    );
    const inFile = new Set<string>();
    const ready: Prisma.CrmLeadCreateManyInput[] = [];
    for (const { row, values: v } of rows) {
      const close = n.date(v.expectedClose);
      if (close === undefined) report.add(row, 'expectedClose', 'DATE_INVALID');
      const fields = {
        title: n.text(v.title),
        contactName: n.text(v.contactName),
        phone: n.code(v.phone),
        email: n.text(v.email)?.toLowerCase() ?? null,
        source: this.word(v.source, SOURCE, 'source', report, row),
        expectedValue: this.money(v.expectedValue, 'expectedValue', report, row),
        expectedClose: close ?? null,
        notes: n.text(v.notes),
      };
      const stageName = n.text(v.stage);
      const stageId = stageName ? stageByName.get(n.fold(stageName)) : stages[0]!.id;
      if (!stageId) report.add(row, 'stage', 'WORD_UNKNOWN');
      const ownerEmail = n.text(v.owner)?.toLowerCase();
      const ownerId = ownerEmail ? owners.get(ownerEmail) : ctx.userId;
      if (!ownerId) report.add(row, 'owner', 'PERSON_NOT_FOUND');
      const lead = this.check(LeadRow, fields, report, row);
      if (!lead) continue;
      const same = key(lead);
      if (inFile.has(same)) {
        report.add(row, 'title', 'DUPLICATE_IN_FILE');
        continue;
      }
      inFile.add(same);
      if (have.has(same)) {
        this.exists(report, opts, row, 'title');
        continue;
      }
      ready.push({
        ...lead,
        expectedClose: lead.expectedClose ? toDate(lead.expectedClose) : null,
        stageId: stageId!,
        ownerId: ownerId!,
        tenantId: ctx.tenantId,
        createdBy: ctx.userId,
      });
    }
    return this.finish(tx, ctx, 'leads', rows, ready, report, opts, async () => {
      for (const part of chunks(ready)) await tx.crmLead.createMany({ data: part });
    });
  }

  // ---------- employees ----------

  /**
   * New employees, with their salary (from the hire date) and bank details when the file has
   * them. The controller has checked that the caller may write those.
   */
  async employees(
    tx: TenantTx,
    ctx: Ctx,
    rows: ImportRow[],
    opts: MasterOptions,
  ): Promise<ImportResult> {
    await this.lock(tx, ctx);
    await lockPayroll(tx, ctx.tenantId);
    const report = new Report();
    const taken = new Set(
      (await tx.employee.findMany({ select: { code: true } })).map((e) => e.code),
    );
    const branches = await tx.branch.findMany({
      where: { isActive: true },
      select: { id: true, code: true, nameAr: true, nameEn: true },
    });
    const has = (v: Values, keys: readonly string[]) => keys.some((k) => n.text(v[k]) !== null);
    const company = rows.some((r) => has(r.values, PAY_COLUMNS))
      ? await companyCountry(tx, ctx.tenantId)
      : null;
    const seen = new Set<string>();
    const ready: {
      employee: Omit<Prisma.EmployeeCreateManyInput, 'tenantId' | 'createdBy'>;
      salary: Omit<z.infer<typeof SalaryBody>, 'effectiveFrom'> | null;
      pay: z.infer<typeof PayBody> | null;
    }[] = [];

    for (const { row, values: v } of rows) {
      const code = n.code(v.code);
      if (code !== null) {
        if (seen.has(code)) {
          report.add(row, 'code', 'DUPLICATE_IN_FILE');
          continue;
        }
        seen.add(code);
        if (taken.has(code)) {
          this.exists(report, opts, row, 'code');
          continue;
        }
      }
      const branch =
        n.text(v.branch) === null && branches.length === 1
          ? branches[0]
          : this.named(v.branch, branches);
      if (!branch) report.add(row, 'branch', n.text(v.branch) ? 'BRANCH_NOT_FOUND' : 'REQUIRED');
      const day = (field: string) => {
        const value = n.date(v[field]);
        if (value !== undefined) return value;
        report.add(row, field, 'VALUE_INVALID');
        return '2000-01-01';
      };
      const annual = this.number(v.annualLeaveDays, 'annualLeaveDays', report, row);
      const file = this.check(
        EmployeeRow,
        {
          code,
          ...this.names(v),
          nationalId: n.code(v.nationalId),
          nationality: n.code(v.nationality)?.toUpperCase() ?? null,
          birthDate: day('birthDate'),
          phone: n.code(v.phone),
          email: n.text(v.email),
          jobTitle: n.text(v.jobTitle),
          department: n.text(v.department),
          hireDate: day('hireDate'),
          contractType: this.word(v.contractType, CONTRACT, 'contractType', report, row) ?? 'open',
          contractEnd: day('contractEnd'),
          annualLeaveDays: annual === null ? null : Number(annual),
          openingLeaveDays: this.number(v.openingLeaveDays, 'openingLeaveDays', report, row) ?? '0',
          openingLeaveDate: day('openingLeaveDate'),
          notes: n.text(v.notes),
        },
        report,
        row,
      );

      const amount = (field: string) => {
        const value = this.money(v[field], field, report, row);
        if (value !== null && compare(value, roundToCurrency(value, company!.currency)) !== 0) {
          report.add(row, field, 'VALUE_INVALID');
        }
        return value;
      };
      let salary = null;
      if (file && has(v, SALARY_COLUMNS)) {
        const basic = amount('basic');
        if (basic !== null && isZero(basic)) report.add(row, 'basic', 'MUST_BE_POSITIVE');
        salary = this.check(
          SalaryBody,
          {
            effectiveFrom: file.hireDate,
            basic,
            housing: amount('housing') ?? '0',
            transport: amount('transport') ?? '0',
            other: amount('other') ?? '0',
          },
          report,
          row,
        );
      }
      let pay = null;
      if (file && has(v, BANK_COLUMNS)) {
        const scheme = this.word(v.insuranceScheme, SCHEME, 'insuranceScheme', report, row);
        if (scheme && scheme !== 'none' && (scheme === 'eg') !== (company!.country === 'EG')) {
          report.add(row, 'insuranceScheme', 'VALUE_INVALID');
        }
        pay = this.check(
          PayBody,
          {
            insuranceScheme: scheme,
            insuredWage: amount('insuredWage'),
            payMethod: this.word(v.payMethod, PAY_METHOD, 'payMethod', report, row) ?? 'bank',
            bankName: n.text(v.bankName),
            iban: n.code(v.iban),
          },
          report,
          row,
        );
      }
      if (report.isBad(row) || !file || !branch) continue;
      ready.push({
        employee: {
          ...file,
          branchId: branch.id,
          birthDate: file.birthDate ? toDate(file.birthDate) : null,
          hireDate: toDate(file.hireDate),
          contractEnd: file.contractEnd ? toDate(file.contractEnd) : null,
          openingLeaveDate: file.openingLeaveDate ? toDate(file.openingLeaveDate) : null,
        },
        salary,
        pay,
      });
    }

    return this.finish(tx, ctx, 'employees', rows, ready, report, opts, async () => {
      for (const part of chunks(ready)) {
        const made = await tx.employee.createManyAndReturn({
          data: part.map((r) => ({
            ...r.employee,
            tenantId: ctx.tenantId,
            createdBy: ctx.userId,
          })),
          select: { id: true, code: true },
        });
        const ids = new Map(made.map((e) => [e.code, e.id]));
        await tx.employeeSalary.createMany({
          data: part.flatMap((r) =>
            r.salary
              ? [
                  {
                    ...r.salary,
                    effectiveFrom: r.employee.hireDate,
                    tenantId: ctx.tenantId,
                    employeeId: ids.get(r.employee.code)!,
                    createdBy: ctx.userId,
                  },
                ]
              : [],
          ),
        });
        await tx.employeePay.createMany({
          data: part.flatMap((r) =>
            r.pay
              ? [{ ...r.pay, tenantId: ctx.tenantId, employeeId: ids.get(r.employee.code)! }]
              : [],
          ),
        });
      }
    });
  }

  // ---------- items ----------

  async items(
    tx: TenantTx,
    ctx: Ctx,
    rows: ImportRow[],
    opts: MasterOptions,
  ): Promise<ImportResult> {
    await this.lock(tx, ctx);
    await lockBarcodes(tx, ctx.tenantId);
    const report = new Report();
    const existing = await tx.item.findMany({ select: { sku: true, barcode: true } });
    const taken = new Set(existing.map((i) => i.sku));
    const further = await tx.itemBarcode.findMany({ select: { code: true } });
    const barcodes = new Set([...existing.map((i) => i.barcode), ...further.map((b) => b.code)]);
    const taxCodes = await tx.taxCode.findMany({
      where: { isActive: true },
      select: { id: true, code: true, rate: true, category: true },
    });
    const seen = new Set<string>();
    const seenBarcodes = new Set<string>();
    const ready: z.infer<typeof ItemBody>[] = [];

    for (const { row, values: v } of rows) {
      const sku = n.code(v.sku);
      if (sku !== null) {
        if (seen.has(sku)) {
          report.add(row, 'sku', 'DUPLICATE_IN_FILE');
          continue;
        }
        seen.add(sku);
        if (taken.has(sku)) {
          this.exists(report, opts, row, 'sku');
          continue;
        }
      }
      const barcode = n.code(v.barcode);
      if (barcode !== null) {
        if (seenBarcodes.has(barcode)) report.add(row, 'barcode', 'DUPLICATE_IN_FILE');
        else if (barcodes.has(barcode)) report.add(row, 'barcode', 'BARCODE_TAKEN');
        seenBarcodes.add(barcode);
      }
      const item = this.check(
        ItemBody,
        {
          sku,
          barcode,
          ...this.names(v),
          baseUnit: n.text(v.baseUnit) ?? 'قطعة',
          isStocked: this.word(v.isStocked, STOCKED, 'isStocked', report, row) ?? true,
          tracking: this.word(v.tracking, TRACKING, 'tracking', report, row) ?? 'none',
          reorderLevel: this.number(v.reorderLevel, 'reorderLevel', report, row),
          salePrice: this.money(v.salePrice, 'salePrice', report, row),
          salePriceGross: this.money(v.salePriceGross, 'salePriceGross', report, row),
          saleTaxCodeId: this.taxCode(v.taxCode, taxCodes, report, row),
        },
        report,
        row,
      );
      if (!item) continue;
      if (bothPrices(item)) {
        report.add(row, 'salePriceGross', 'PRICE_AMBIGUOUS');
        continue;
      }
      if (item.salePriceGross !== null) {
        const rate = taxCodes.find((t) => t.id === item.saleTaxCodeId)?.rate.toFixed() ?? '0';
        item.salePrice = priceBeforeTax(item.salePriceGross, rate);
      }
      ready.push(item);
    }
    return this.finish(tx, ctx, 'items', rows, ready, report, opts, async () => {
      for (const part of chunks(ready)) {
        await tx.item.createMany({ data: part.map((i) => ({ tenantId: ctx.tenantId, ...i })) });
      }
    });
  }

  /** By the company's own code, or by a rate such as "15%" when only one taxed code has it. */
  private taxCode(
    value: string | undefined,
    codes: { id: string; code: string; rate: { toFixed(): string }; category: string }[],
    report: Report,
    row: number,
  ): string | null {
    const v = n.code(value);
    if (v === null) return null;
    const byCode = codes.find((c) => c.code.toLowerCase() === v.toLowerCase());
    if (byCode) return byCode.id;
    const rate = n.decimal(v.replace(/[%٪]$/, ''));
    if (rate && !rate.startsWith('-') && !isZero(rate)) {
      const same = codes.filter((c) => c.category === 'S' && compare(c.rate.toFixed(), rate) === 0);
      if (same.length === 1) return same[0]!.id;
    }
    report.add(row, 'taxCode', 'TAX_CODE_NOT_FOUND');
    return null;
  }

  // ---------- chart of accounts ----------

  /** Adds accounts under the company's chart; parents may come from the chart or the same file. */
  async accounts(
    tx: TenantTx,
    ctx: Ctx,
    rows: ImportRow[],
    opts: MasterOptions,
  ): Promise<ImportResult> {
    await this.lock(tx, ctx);
    const existing = await tx.account.findMany({
      select: { id: true, code: true, type: true, isPostable: true },
    });
    // The starting chart holds the control accounts documents post to, and is made only once.
    if (existing.length === 0) throw new ConflictException({ code: 'ACCOUNTING_NOT_SET_UP' });
    const report = new Report();
    const chart = new Map(existing.map((a) => [a.code, a]));

    interface Pending {
      row: number;
      values: Values;
      code: string;
      parent: string | null;
    }
    const pending = new Map<string, Pending>();
    for (const { row, values } of rows) {
      const code = n.code(values.code);
      if (code === null) {
        report.add(row, 'code', 'REQUIRED');
      } else if (pending.has(code)) {
        report.add(row, 'code', 'DUPLICATE_IN_FILE');
      } else if (chart.has(code)) {
        this.exists(report, opts, row, 'code');
      } else {
        pending.set(code, { row, values, code, parent: n.code(values.parentCode) });
      }
    }
    const parents = new Set([...pending.values()].map((p) => p.parent));

    type Ready = Omit<z.infer<typeof AccountBody>, 'parentId'> & { parent: string | null };
    const done = new Map<string, Ready>();
    /** Accounts by depth: each level's parents are in the chart or in an earlier level. */
    const levels: Ready[][] = [];
    let left = [...pending.values()];
    while (left.length > 0) {
      const now = left.filter((p) => !p.parent || chart.has(p.parent) || done.has(p.parent));
      if (now.length === 0) break;
      const level: Ready[] = [];
      for (const p of now) {
        const v = p.values;
        const parent = p.parent ? (chart.get(p.parent) ?? done.get(p.parent)!) : null;
        const type = this.word(v.type, ACCOUNT_TYPE, 'type', report, p.row) ?? parent?.type ?? null;
        if (parent?.isPostable) report.add(p.row, 'parentCode', 'PARENT_MUST_BE_GROUP');
        if (parent && type && parent.type !== type) {
          report.add(p.row, 'type', 'PARENT_TYPE_MISMATCH');
        }
        const group = this.word(v.isGroup, YES_NO, 'isGroup', report, p.row);
        const account = this.check(
          AccountBody.omit({ parentId: true }),
          {
            code: p.code,
            ...this.names(v),
            type,
            isPostable: !(group ?? parents.has(p.code)),
            currency: n.text(v.currency)?.toUpperCase() ?? null,
          },
          report,
          p.row,
        );
        if (account) level.push({ ...account, parent: p.parent });
      }
      for (const a of level) done.set(a.code, a);
      levels.push(level);
      left = left.filter((p) => !now.includes(p));
    }
    // What is left has a parent that is missing, refused, or below the account itself.
    for (const p of left) {
      report.add(
        p.row,
        'parentCode',
        pending.has(p.parent!) ? 'PARENT_HAS_ERRORS' : 'PARENT_NOT_FOUND',
      );
    }

    const ready = levels.flat();
    return this.finish(tx, ctx, 'accounts', rows, ready, report, opts, async () => {
      const ids = new Map(existing.map((a) => [a.code, a.id]));
      for (const level of levels) {
        for (const part of chunks(level)) {
          const made = await tx.account.createManyAndReturn({
            data: part.map(({ parent, ...a }) => ({
              tenantId: ctx.tenantId,
              ...a,
              parentId: parent ? ids.get(parent)! : null,
            })),
            select: { id: true, code: true },
          });
          for (const a of made) ids.set(a.code, a.id);
        }
      }
    });
  }

  // ---------- fixed assets ----------

  /**
   * Assets the company already owns, with what was depreciated before Trova. Register only: their
   * cost and accumulated depreciation reach the ledger with the opening balances.
   */
  async assets(
    tx: TenantTx,
    ctx: Ctx,
    rows: ImportRow[],
    opts: AssetOptions,
  ): Promise<ImportResult> {
    await this.lock(tx, ctx);
    const opening = await this.openDate(tx, opts.date);
    const currency = await this.baseCurrency(tx, ctx);
    const report = new Report();
    const taken = new Set((await tx.asset.findMany({ select: { code: true } })).map((a) => a.code));
    const categories = await tx.assetCategory.findMany();
    const branches = await tx.branch.findMany({
      where: { isActive: true },
      select: { id: true, code: true, nameAr: true, nameEn: true },
    });
    const seen = new Set<string>();
    const ready: Prisma.AssetCreateManyInput[] = [];
    let cost = '0';
    let accumulated = '0';

    for (const { row, values: v } of rows) {
      const code = n.code(v.code);
      if (code !== null) {
        if (seen.has(code)) {
          report.add(row, 'code', 'DUPLICATE_IN_FILE');
          continue;
        }
        seen.add(code);
        if (taken.has(code)) {
          this.exists(report, opts, row, 'code');
          continue;
        }
      }
      const category = this.named(v.category, categories);
      if (!category) {
        report.add(row, 'category', n.text(v.category) ? 'CATEGORY_NOT_FOUND' : 'REQUIRED');
      }
      const branch =
        n.text(v.branch) === null && branches.length === 1
          ? branches[0]
          : this.named(v.branch, branches);
      if (!branch) report.add(row, 'branch', n.text(v.branch) ? 'BRANCH_NOT_FOUND' : 'REQUIRED');

      const amount = (field: string) => {
        const value = this.money(v[field], field, report, row);
        return value === null ? null : roundToCurrency(value, currency);
      };
      const assetCost = amount('cost');
      const salvageValue = amount('salvageValue') ?? '0';
      const opened = amount('openingAccumulated');
      const givenMonths = this.number(v.openingMonths, 'openingMonths', report, row);
      const life = this.assetLife(v, report, row) ?? category?.usefulLifeMonths ?? null;

      const acquired = n.date(v.acquisitionDate);
      if (acquired === undefined) report.add(row, 'acquisitionDate', 'VALUE_INVALID');
      const bought = acquired ? toDate(acquired) : null;
      // A purchase from that day on needs its own entry, which the register screen writes.
      if (bought && bought >= opening) report.add(row, 'acquisitionDate', 'ACQUIRED_AFTER_START');

      // Depreciation starts the month after purchase, as for an asset added by hand.
      const first = bought ? monthStart(bought, 1) : null;
      const start = first && first > monthStart(opening) ? first : monthStart(opening);
      const passed = first
        ? (start.getUTCFullYear() - first.getUTCFullYear()) * 12 +
          start.getUTCMonth() -
          first.getUTCMonth()
        : 0;
      // An old asset without this figure is more likely a missed column than one never depreciated.
      if (opened === null && passed > 0 && !report.isBad(row)) {
        report.add(row, 'openingAccumulated', 'ACCUMULATED_REQUIRED');
      }
      const past = opened ?? '0';
      const months =
        givenMonths !== null
          ? Number(givenMonths)
          : isZero(past)
            ? 0
            : Math.min(passed, life ?? passed, MAX_LIFE_MONTHS);

      const asset = this.check(
        AssetRow,
        {
          code,
          name: n.text(v.name),
          acquisitionDate: acquired === undefined ? '2000-01-01' : acquired,
          // Text that is not a number has its error already.
          cost: assetCost ?? (n.text(v.cost) === null ? null : '1'),
          salvageValue,
          openingAccumulated: past,
          openingMonths: months,
        },
        report,
        row,
      );
      if (!asset || !category || !branch || !bought || life === null) continue;
      const covered = add(asset.salvageValue, asset.openingAccumulated);
      if (isZero(asset.cost)) report.add(row, 'cost', 'MUST_BE_POSITIVE');
      else if (compare(covered, asset.cost) > 0) {
        report.add(row, 'openingAccumulated', 'DEPRECIATED_OVER_COST');
      } else if (months >= life && compare(covered, asset.cost) < 0) {
        report.add(row, 'openingMonths', 'LIFE_ENDED');
      }
      if (report.isBad(row)) continue;
      cost = add(cost, asset.cost);
      accumulated = add(accumulated, asset.openingAccumulated);
      ready.push({
        tenantId: ctx.tenantId,
        categoryId: category.id,
        branchId: branch.id,
        code: asset.code,
        name: asset.name,
        acquisitionDate: bought,
        depreciationStart: start,
        method: category.method,
        usefulLifeMonths: life,
        cost: asset.cost,
        salvageValue: asset.salvageValue,
        accumulated: asset.openingAccumulated,
        monthsDepreciated: months,
        createdBy: ctx.userId,
      });
    }
    return this.finish(
      tx,
      ctx,
      'assets',
      rows,
      ready,
      report,
      opts,
      async () => {
        for (const part of chunks(ready)) await tx.asset.createMany({ data: part });
      },
      {
        cost: roundToCurrency(cost, currency),
        accumulated: roundToCurrency(accumulated, currency),
      },
    );
  }

  /** The useful life in months, from either column; null leaves the category's own. */
  private assetLife(v: Values, report: Report, row: number): number | null {
    const months = this.number(v.usefulLifeMonths, 'usefulLifeMonths', report, row);
    const years = this.number(v.usefulLifeYears, 'usefulLifeYears', report, row);
    if (months === null && years === null) return null;
    const field = months === null ? 'usefulLifeYears' : 'usefulLifeMonths';
    const life = months ?? mul(years!, '12');
    const whole = Number(life);
    if (!Number.isInteger(whole) || whole < 1 || whole > MAX_LIFE_MONTHS) {
      report.add(row, field, 'VALUE_INVALID');
      return null;
    }
    if (months !== null && years !== null && compare(months, mul(years, '12')) !== 0) {
      report.add(row, 'usefulLifeYears', 'LIFE_MISMATCH');
    }
    return whole;
  }

  /** By code, or by a name that only one record has. */
  private named<T extends { code: string; nameAr: string; nameEn: string }>(
    value: string | undefined,
    list: T[],
  ): T | undefined {
    const v = n.code(value);
    if (v === null) return undefined;
    const byCode = list.find((r) => r.code.toLowerCase() === v.toLowerCase());
    if (byCode) return byCode;
    const key = n.fold(n.text(value)!);
    const same = list.filter((r) => n.fold(r.nameAr) === key || n.fold(r.nameEn) === key);
    return same.length === 1 ? same[0] : undefined;
  }

  // ---------- opening stock ----------

  /** Draft opening adjustments, split by warehouse. An item opens once per warehouse and lot. */
  async openingStock(
    tx: TenantTx,
    ctx: Ctx,
    rows: ImportRow[],
    opts: OpeningOptions,
  ): Promise<ImportResult> {
    await this.lock(tx, ctx);
    const date = await this.openDate(tx, opts.date);
    const offsetAccountId = await this.offsetAccount(tx, opts.offsetAccountId);
    if (!offsetAccountId) throw new BadRequestException({ code: 'OFFSET_ACCOUNT_REQUIRED' });

    const report = new Report();
    const items = new Map(
      (
        await tx.item.findMany({
          select: { id: true, sku: true, isActive: true, isStocked: true, tracking: true },
        })
      ).map((i) => [i.sku, i]),
    );
    const warehouses = await tx.warehouse.findMany({
      where: { isActive: true },
      select: { id: true, code: true },
      orderBy: { code: 'asc' },
    });
    // A rep's van is never the warehouse a file means when it names none.
    const vans = new Set(
      (await tx.distRep.findMany({ select: { vanWarehouseId: true } })).map(
        (r) => r.vanWarehouseId,
      ),
    );
    const stores = warehouses.filter((w) => !vans.has(w.id));
    const opened = await tx.stockAdjustmentLine.findMany({
      where: { adjustment: { kind: 'opening', status: { not: 'rejected' } } },
      select: { itemId: true, lotCode: true, adjustment: { select: { warehouseId: true } } },
    });
    const key = (warehouseId: string, itemId: string, lot: string | null | undefined) =>
      `${warehouseId} ${itemId} ${lot ?? ''}`;
    const taken = new Set(opened.map((l) => key(l.adjustment.warehouseId, l.itemId, l.lotCode)));
    const seen = new Set<string>();
    const serials = new Set<string>();
    const byWarehouse = new Map<string, AdjustmentLineInput[]>();
    let value = '0';
    let ready = 0;

    for (const { row, values: v } of rows) {
      const qty = this.number(v.qty, 'qty', report, row);
      if (qty === null) {
        if (!report.isBad(row)) report.add(row, 'qty', 'REQUIRED');
      } else if (isZero(qty)) {
        // Exports list every item; one with nothing on hand has nothing to open.
        report.skipped += 1;
        continue;
      } else if (!/^\d{1,16}(\.\d{1,4})?$/.test(qty)) {
        report.add(row, 'qty', 'VALUE_INVALID');
      }
      const cost = this.money(v.unitCost, 'unitCost', report, row);
      if (cost === null && !report.isBad(row)) report.add(row, 'unitCost', 'REQUIRED');

      const sku = n.code(v.sku);
      const item = sku === null ? undefined : items.get(sku);
      if (sku === null) report.add(row, 'sku', 'REQUIRED');
      else if (!item) report.add(row, 'sku', 'ITEM_NOT_FOUND');
      else if (!item.isActive || !item.isStocked) report.add(row, 'sku', 'ITEM_NOT_STOCKABLE');

      const whCode = n.code(v.warehouseCode);
      const wh =
        whCode === null
          ? stores.length === 1
            ? stores[0]
            : undefined
          : warehouses.find((w) => w.code === whCode);
      if (!wh) {
        report.add(row, 'warehouseCode', whCode === null ? 'REQUIRED' : 'WAREHOUSE_NOT_FOUND');
      }

      const lotCode = n.code(v.lotCode);
      const expiry = n.date(v.expiryDate);
      if (expiry === undefined) report.add(row, 'expiryDate', 'VALUE_INVALID');
      if (lotCode !== null && lotCode.length > 80) report.add(row, 'lotCode', 'VALUE_INVALID');
      if (item) {
        if (item.tracking === 'none' && lotCode) report.add(row, 'lotCode', 'LOT_NOT_TRACKED');
        if (item.tracking !== 'none' && !lotCode) report.add(row, 'lotCode', 'LOT_REQUIRED');
        if (expiry && item.tracking === 'none') report.add(row, 'expiryDate', 'LOT_NOT_TRACKED');
        if (item.tracking === 'serial') {
          if (qty !== null && compare(qty, '1') !== 0) {
            report.add(row, 'qty', 'SERIAL_QTY_MUST_BE_ONE');
          }
          // One serial is one unit, wherever it is.
          const serial = `${item.id} ${lotCode ?? ''}`;
          if (lotCode && serials.has(serial)) report.add(row, 'lotCode', 'DUPLICATE_IN_FILE');
          serials.add(serial);
        }
      }
      if (report.isBad(row) || !item || !wh || qty === null || cost === null) continue;
      const k = key(wh.id, item.id, lotCode);
      if (seen.has(k)) {
        report.add(row, 'sku', 'DUPLICATE_IN_FILE');
        continue;
      }
      seen.add(k);
      if (taken.has(k)) {
        report.add(row, 'sku', 'OPENING_STOCK_EXISTS');
        continue;
      }
      const lines = byWarehouse.get(wh.id) ?? [];
      byWarehouse.set(wh.id, lines);
      lines.push({
        itemId: item.id,
        qty,
        unitCost: cost,
        ...(lotCode ? { lotCode } : {}),
        ...(expiry ? { expiryDate: toDate(expiry) } : {}),
      });
      value = add(value, mul(qty, cost));
      ready += 1;
    }

    const currency = await this.baseCurrency(tx, ctx);
    return this.finish(
      tx,
      ctx,
      'opening-stock',
      rows,
      { length: ready },
      report,
      opts,
      async () => {
        const made: string[] = [];
        for (const [warehouseId, lines] of byWarehouse) {
          for (const part of chunks(lines, STOCK_LINES_PER_DOC)) {
            const doc = await this.adjustments.createDraft(tx, ctx, {
              kind: 'opening',
              warehouseId,
              date,
              offsetAccountId,
              memo: 'استيراد رصيد المخزون الافتتاحي',
              lines: part,
            });
            made.push(doc.id);
          }
        }
        return made;
      },
      { value: roundToCurrency(value, currency) },
    );
  }

  // ---------- opening balances ----------

  /**
   * One draft journal entry for the whole trial balance. Whatever does not balance goes to the
   * equity account the user picked. A company has one opening entry until it is deleted or reversed.
   */
  async openingBalances(
    tx: TenantTx,
    ctx: Ctx,
    rows: ImportRow[],
    opts: OpeningOptions,
  ): Promise<ImportResult> {
    await this.lock(tx, ctx);
    const date = await this.openDate(tx, opts.date);
    const offsetAccountId = await this.offsetAccount(tx, opts.offsetAccountId);
    const open = await tx.journalEntry.count({
      where: { purpose: 'opening', status: { not: 'reversed' } },
    });
    if (open > 0) throw new ConflictException({ code: 'OPENING_ENTRY_EXISTS' });

    const report = new Report();
    const currency = await this.baseCurrency(tx, ctx);
    const accounts = new Map(
      (
        await tx.account.findMany({
          select: {
            id: true,
            code: true,
            isActive: true,
            isPostable: true,
            controlKind: true,
            currency: true,
          },
        })
      ).map((a) => [a.code, a]),
    );
    const codes = rows.map((r) => n.code(r.values.partyCode)).filter((c) => c !== null);
    const party = { where: { code: { in: codes } }, select: { id: true, code: true } };
    const customers = new Map((await tx.customer.findMany(party)).map((c) => [c.code, c.id]));
    const suppliers = new Map((await tx.supplier.findMany(party)).map((s) => [s.code, s.id]));

    const lines: LineInput[] = [];
    let debits = '0';
    let credits = '0';
    for (const { row, values: v } of rows) {
      const side = (field: 'debit' | 'credit') => {
        const amount = this.money(v[field], field, report, row);
        return amount === null ? '0' : roundToCurrency(amount, currency);
      };
      const debit = side('debit');
      const credit = side('credit');
      if (report.isBad(row)) continue;
      if (isZero(debit) && isZero(credit)) {
        report.skipped += 1;
        continue;
      }
      if (!isZero(debit) && !isZero(credit)) report.add(row, 'debit', 'BOTH_SIDES');

      const code = n.code(v.accountCode);
      const account = code === null ? undefined : accounts.get(code);
      const partyCode = n.code(v.partyCode);
      let partyId: string | undefined;
      if (code === null) report.add(row, 'accountCode', 'REQUIRED');
      else if (!account) report.add(row, 'accountCode', 'ACCOUNT_NOT_FOUND');
      else if (!account.isActive || !account.isPostable) {
        report.add(row, 'accountCode', 'ACCOUNT_NOT_POSTABLE');
      } else if (account.controlKind === 'inventory') {
        // The opening stock document posts this account; both would count it twice.
        report.add(row, 'accountCode', 'USE_OPENING_STOCK');
      } else if (account.currency && account.currency !== currency) {
        report.add(row, 'accountCode', 'FOREIGN_CURRENCY_ACCOUNT');
      } else if (account.controlKind === 'ar' || account.controlKind === 'ap') {
        const list = account.controlKind === 'ar' ? customers : suppliers;
        if (partyCode === null) report.add(row, 'partyCode', 'PARTY_REQUIRED');
        else if (!(partyId = list.get(partyCode))) report.add(row, 'partyCode', 'PARTY_NOT_FOUND');
      } else if (partyCode !== null) {
        report.add(row, 'partyCode', 'PARTY_NOT_ALLOWED');
      }
      const description = n.text(v.description);
      if (description && description.length > 300) report.add(row, 'description', 'VALUE_INVALID');
      if (report.isBad(row)) continue;
      debits = add(debits, debit);
      credits = add(credits, credit);
      lines.push({
        accountId: account!.id,
        ...(isZero(debit) ? { credit } : { debit }),
        ...(description ? { description } : {}),
        ...(partyId
          ? { partyId, partyType: account!.controlKind === 'ar' ? 'customer' : 'supplier' }
          : {}),
      });
    }

    const difference = sub(debits, credits);
    const totals = {
      debit: roundToCurrency(debits, currency),
      credit: roundToCurrency(credits, currency),
      difference: roundToCurrency(difference, currency),
    };
    return this.finish(
      tx,
      ctx,
      'opening-balances',
      rows,
      lines,
      report,
      opts,
      async () => {
        const all = [...lines];
        if (!isZero(difference)) {
          if (!offsetAccountId) throw new BadRequestException({ code: 'OFFSET_ACCOUNT_REQUIRED' });
          const abs = totals.difference.replace(/^-/, '');
          all.push({
            accountId: offsetAccountId,
            ...(compare(difference, '0') > 0 ? { credit: abs } : { debit: abs }),
            description: 'فرق الأرصدة الافتتاحية',
          });
        }
        if (all.length < 2) throw new BadRequestException({ code: 'ENTRY_NEEDS_TWO_LINES' });
        const branch = await tx.branch.findFirst({
          where: { isActive: true },
          select: { id: true },
          orderBy: { createdAt: 'asc' },
        });
        if (!branch) throw new BadRequestException({ code: 'BRANCH_NOT_FOUND' });
        const entry = await this.journal.createDraft(tx, ctx, {
          date,
          branchId: branch.id,
          memo: 'الأرصدة الافتتاحية',
          purpose: 'opening',
          lines: all,
        });
        return [entry.id];
      },
      totals,
    );
  }

  // ---------- shared ----------

  /** Report a check, or write: refuse the whole file when any row has an error. */
  private async finish(
    tx: TenantTx,
    ctx: Ctx,
    entity: string,
    rows: ImportRow[],
    ready: { length: number },
    report: Report,
    opts: ImportOptions,
    write: () => Promise<string[] | void>,
    totals?: Record<string, string>,
  ): Promise<ImportResult> {
    const result = report.result(rows.length, ready.length, totals ? { totals } : {});
    if (opts.dryRun) return result;
    if (result.errorCount > 0) {
      throw new ConflictException({ code: 'IMPORT_HAS_ERRORS', result });
    }
    if (ready.length === 0) throw new ConflictException({ code: 'IMPORT_NOTHING_TO_ADD' });
    const documents = (await write()) ?? [];
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: `import.${entity}`,
      entity: 'tenant',
      entityId: ctx.tenantId,
      after: {
        created: ready.length,
        skipped: result.skipped,
        ...(opts.fileName ? { fileName: opts.fileName } : {}),
        ...(documents.length ? { documents } : {}),
      },
    });
    return { ...result, documents };
  }

  /** One import at a time per company: two could each find a code free and both take it. */
  private async lock(tx: TenantTx, ctx: Ctx): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`import:${ctx.tenantId}`}, 0))`;
  }

  private exists(report: Report, opts: MasterOptions, row: number, field: string): void {
    if (opts.skipExisting) report.skipped += 1;
    else report.add(row, field, 'ALREADY_EXISTS');
  }

  /** The same schema the single-record endpoint uses, with its issues as row errors. */
  private check<S extends z.ZodType>(
    schema: S,
    value: Record<string, unknown>,
    report: Report,
    row: number,
  ): z.infer<S> | null {
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      for (const field of new Set(parsed.error.issues.map((i) => String(i.path[0] ?? '')))) {
        // Both names are missing together (see names()): one message is enough.
        if (field === 'nameEn' && value.nameAr === null) continue;
        const code =
          value[field] === null
            ? 'REQUIRED'
            : field === 'sku' || field === 'code'
              ? 'CODE_INVALID'
              : 'VALUE_INVALID';
        report.add(row, field || null, code);
      }
    }
    return parsed.success && !report.isBad(row) ? parsed.data : null;
  }

  /** One name is enough: the other language takes the same text. */
  private names(v: Values) {
    const ar = n.text(v.nameAr);
    const en = n.text(v.nameEn);
    return { nameAr: ar ?? en, nameEn: en ?? ar };
  }

  private number(
    value: string | undefined,
    field: string,
    report: Report,
    row: number,
  ): string | null {
    const v = n.decimal(value);
    if (v !== undefined && !v?.startsWith('-')) return v;
    report.add(row, field, v === undefined ? 'NUMBER_INVALID' : 'NEGATIVE_NOT_ALLOWED');
    return null;
  }

  /** A price, cost or amount. Averages exported with long fractions are rounded to six places. */
  private money(
    value: string | undefined,
    field: string,
    report: Report,
    row: number,
  ): string | null {
    const v = this.number(value, field, report, row);
    if (v === null) return null;
    if (v.split('.')[0]!.length > 14) {
      report.add(row, field, 'NUMBER_INVALID');
      return null;
    }
    return round(v, 6);
  }

  private word<T>(
    value: string | undefined,
    words: Map<string, T>,
    field: string,
    report: Report,
    row: number,
  ): T | null {
    const w = n.word(value, words);
    if (w !== undefined) return w;
    report.add(row, field, 'WORD_UNKNOWN');
    return null;
  }

  private async baseCurrency(tx: TenantTx, ctx: Ctx): Promise<string> {
    const t = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    return t.baseCurrency;
  }

  /** The draft is posted later, but a date no period covers is better refused now. */
  private async openDate(tx: TenantTx, value: string): Promise<Date> {
    const date = toDate(value);
    const period = await tx.fiscalPeriod.findFirst({
      where: { startDate: { lte: date }, endDate: { gte: date } },
      select: { status: true },
    });
    // A year the posting would open is fine; a check run must not be the thing that opens it.
    if (!period && !(await yearWouldOpen(tx, date))) {
      throw new ConflictException({ code: 'NO_FISCAL_PERIOD', date: fmt(date) });
    }
    if (period?.status === 'closed') {
      throw new ConflictException({ code: 'PERIOD_CLOSED', date: fmt(date) });
    }
    return date;
  }

  private async offsetAccount(tx: TenantTx, id: string | undefined): Promise<string | null> {
    if (!id) return null;
    const a = await tx.account.findUnique({
      where: { id },
      select: { type: true, isActive: true, isPostable: true, controlKind: true, currency: true },
    });
    const currencyOk = a && !a.currency;
    if (!currencyOk || a.type !== 'equity' || !a.isActive || !a.isPostable || a.controlKind) {
      throw new BadRequestException({ code: 'OPENING_OFFSET_MUST_BE_EQUITY' });
    }
    return id;
  }
}

function chunks<T>(list: T[], size = WRITE_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}
