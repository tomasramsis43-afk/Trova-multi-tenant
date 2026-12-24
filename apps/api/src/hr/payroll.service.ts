import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { add, compare, isZero, roundToCurrency, sub } from '@trova/money';
import { fmt } from '../accounting/dates.js';
import { JournalService, type LineInput } from '../accounting/journal.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { writeAudit } from '../common/audit.js';
import { nextSalesNumber } from '../sales/posting.js';
import { calculateSlip, type SlipResult } from './calc.js';
import { companyCountry, EmployeeService, lockPayroll, type Ctx } from './employee.service.js';
import { validIban } from './iban.js';
import {
  daysLost,
  endOfService,
  endOfServiceAccrual,
  monthEnd,
  type Country,
  type Scheme,
} from './rules.js';

export const PAYROLL_DOC = 'payroll.run';

export interface PayInput {
  insuranceScheme: Scheme;
  insuredWage: string | null;
  raisedTaxExemption: boolean;
  payMethod: 'bank' | 'cash';
  bankName: string | null;
  iban: string | null;
}

export interface SalaryInput {
  effectiveFrom: Date;
  basic: string;
  housing: string;
  transport: string;
  other: string;
}

export interface LoanInput {
  date: Date;
  amount: string;
  installment: string;
  startMonth: Date;
  /** Cash or bank the money left from. */
  accountId: string;
  memo: string | null;
}

export interface SlipInputs {
  absenceDays?: string;
  overtimeHours?: string;
  nightHours?: string;
  bonus?: string;
  penalty?: string;
  note?: string | null;
  insuranceDue?: boolean | null;
  endOfService?: string | null;
  leaveDays?: string | null;
}

export interface PayrollAccounts {
  salaryExpenseId: string;
  insuranceExpenseId: string;
  endOfServiceExpenseId: string;
  salariesPayableId: string;
  insurancePayableId: string;
  taxPayableId: string | null;
  advancesId: string;
}

export interface PayrollSettingsInput extends PayrollAccounts {
  /** Left as it is when not sent. */
  eosProvision?: boolean;
  eosProvisionAccountId?: string | null;
}

export interface RepaymentInput {
  date: Date;
  amount: string;
  /** Cash or bank the money came into. */
  accountId: string;
  memo: string | null;
}

const ACCOUNT_TYPES = {
  salaryExpenseId: 'expense',
  insuranceExpenseId: 'expense',
  endOfServiceExpenseId: 'expense',
  salariesPayableId: 'liability',
  insurancePayableId: 'liability',
  taxPayableId: 'liability',
  advancesId: 'asset',
} as const satisfies Record<keyof PayrollAccounts, string>;

/** Where the starting chart of accounts puts them (accounting/chart-template.ts). */
const USUAL_CODES: Record<keyof PayrollAccounts, string> = {
  salaryExpenseId: '5102',
  insuranceExpenseId: '5102',
  endOfServiceExpenseId: '5102',
  salariesPayableId: '2105',
  insurancePayableId: '2107',
  taxPayableId: '2108',
  advancesId: '1107',
};

const SLIP_INPUTS = {
  absenceDays: true,
  overtimeHours: true,
  nightHours: true,
  bonus: true,
  penalty: true,
  insuranceDue: true,
  endOfService: true,
  leaveDays: true,
} as const satisfies Prisma.PayrollSlipSelect;
type StoredInputs = Prisma.PayrollSlipGetPayload<{ select: typeof SLIP_INPUTS }>;

const EMPLOYEE_FACTS = {
  id: true,
  code: true,
  hireDate: true,
  endDate: true,
  endReason: true,
  birthDate: true,
  contractType: true,
  costCenterId: true,
  annualLeaveDays: true,
  openingLeaveDays: true,
  openingLeaveDate: true,
  pay: true,
  salaries: { orderBy: { effectiveFrom: 'desc' } },
  leaves: true,
  loans: { where: { reversalEntryId: null }, orderBy: [{ startMonth: 'asc' }, { id: 'asc' }] },
} as const satisfies Prisma.EmployeeSelect;
type EmployeeFacts = Prisma.EmployeeGetPayload<{ select: typeof EMPLOYEE_FACTS }>;

/**
 * Salaries, advances and payrolls. A payroll is worked out per person (calc.ts), checked by a
 * person, then posted as one entry: wages and the employer's insurance against what is owed to the
 * employees, social insurance and the tax authority. Paying it is a second entry.
 */
@Injectable()
export class PayrollService implements OnModuleInit {
  constructor(
    private readonly journal: JournalService,
    private readonly approvals: ApprovalsService,
    private readonly employees: EmployeeService,
  ) {}

  onModuleInit(): void {
    this.approvals.onDecided(PAYROLL_DOC, async (tx, req) => {
      const ctx = { tenantId: req.tenantId, userId: req.requestedBy };
      if (req.status === 'approved') {
        await this.post(tx, ctx, req.docId);
      } else if (req.status === 'rejected' || req.status === 'cancelled') {
        // Back to the person who prepared it: the month still has to be paid.
        await tx.payrollRun.update({
          where: { id: req.docId },
          data: { status: 'draft' },
          select: { id: true },
        });
      }
    });
  }

  // ---------- accounts ----------

  /** The saved accounts, or the usual ones of the starting chart to confirm. */
  async settings(tx: TenantTx, tenantId: string) {
    const saved = await tx.payrollSettings.findUnique({ where: { tenantId } });
    const { country } = await companyCountry(tx, tenantId);
    if (saved) {
      return {
        saved: true,
        country,
        salaryExpenseId: saved.salaryExpenseId,
        insuranceExpenseId: saved.insuranceExpenseId,
        endOfServiceExpenseId: saved.endOfServiceExpenseId,
        salariesPayableId: saved.salariesPayableId,
        insurancePayableId: saved.insurancePayableId,
        taxPayableId: saved.taxPayableId,
        advancesId: saved.advancesId,
        eosProvision: saved.eosProvision,
        eosProvisionAccountId: saved.eosProvisionAccountId,
      };
    }
    const found = await tx.account.findMany({
      where: {
        code: { in: Object.values(USUAL_CODES) },
        isPostable: true,
        isActive: true,
        controlKind: null,
      },
      select: { id: true, code: true, type: true },
    });
    const usual = (key: keyof PayrollAccounts) =>
      found.find((a) => a.code === USUAL_CODES[key] && a.type === ACCOUNT_TYPES[key])?.id ?? null;
    return {
      saved: false,
      country,
      salaryExpenseId: usual('salaryExpenseId'),
      insuranceExpenseId: usual('insuranceExpenseId'),
      endOfServiceExpenseId: usual('endOfServiceExpenseId'),
      salariesPayableId: usual('salariesPayableId'),
      insurancePayableId: usual('insurancePayableId'),
      taxPayableId: country === 'EG' ? usual('taxPayableId') : null,
      advancesId: usual('advancesId'),
      eosProvision: false,
      eosProvisionAccountId: null,
    };
  }

  async saveSettings(tx: TenantTx, ctx: Ctx, input: PayrollSettingsInput): Promise<void> {
    await lockPayroll(tx, ctx.tenantId);
    const { country } = await companyCountry(tx, ctx.tenantId);
    if (country === 'EG' && !input.taxPayableId) {
      throw new BadRequestException({ code: 'TAX_ACCOUNT_REQUIRED' });
    }
    for (const [key, type] of Object.entries(ACCOUNT_TYPES)) {
      const id = input[key as keyof PayrollAccounts];
      if (id) await this.checkAccount(tx, id, type);
    }
    const saved = await tx.payrollSettings.findUnique({ where: { tenantId: ctx.tenantId } });
    const eosProvision = input.eosProvision ?? saved?.eosProvision ?? false;
    const provisionAccount =
      input.eosProvisionAccountId === undefined
        ? (saved?.eosProvisionAccountId ?? null)
        : input.eosProvisionAccountId;
    if (eosProvision && !provisionAccount) {
      throw new BadRequestException({ code: 'EOS_PROVISION_ACCOUNT_REQUIRED' });
    }
    if (eosProvision && provisionAccount) {
      await this.checkAccount(tx, provisionAccount, 'liability');
      // Sharing a payable account would mix the provision into what is paid out every month.
      const payables = [input.salariesPayableId, input.insurancePayableId, input.taxPayableId];
      if (payables.includes(provisionAccount)) {
        throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
      }
    }
    await tx.payrollSettings.upsert({
      where: { tenantId: ctx.tenantId },
      create: { ...input, tenantId: ctx.tenantId },
      update: input,
      select: { tenantId: true },
    });
    await this.audit(tx, ctx, 'settings.update', ctx.tenantId, { eosProvision });
  }

  // ---------- what a person earns ----------

  async savePay(tx: TenantTx, ctx: Ctx, employeeId: string, input: PayInput): Promise<void> {
    await lockPayroll(tx, ctx.tenantId);
    await this.employees.find(tx, employeeId);
    const { country } = await companyCountry(tx, ctx.tenantId);
    if (
      input.insuranceScheme !== 'none' &&
      (input.insuranceScheme === 'eg') !== (country === 'EG')
    ) {
      throw new BadRequestException({ code: 'INSURANCE_SCHEME_INVALID' });
    }
    await tx.employeePay.upsert({
      where: { employeeId },
      create: { ...input, employeeId, tenantId: ctx.tenantId },
      update: input,
      select: { employeeId: true },
    });
    await this.audit(tx, ctx, 'pay.update', employeeId, {});
  }

  /** A raise is a new salary from a day on; the same day again corrects it. */
  async setSalary(tx: TenantTx, ctx: Ctx, employeeId: string, input: SalaryInput): Promise<void> {
    await lockPayroll(tx, ctx.tenantId);
    await this.employees.find(tx, employeeId);
    const { currency } = await companyCountry(tx, ctx.tenantId);
    if (compare(input.basic, '0') <= 0) throw new BadRequestException({ code: 'BASIC_REQUIRED' });
    [input.basic, input.housing, input.transport, input.other].forEach((v) =>
      this.exact(v, currency),
    );
    const { effectiveFrom, ...amounts } = input;
    const key = { tenantId: ctx.tenantId, employeeId, effectiveFrom };
    await tx.employeeSalary.upsert({
      where: { tenantId_employeeId_effectiveFrom: key },
      create: { ...key, ...amounts, createdBy: ctx.userId },
      update: amounts,
      select: { id: true },
    });
    // The amount stays out of the log: people who read it may not see salaries.
    await this.audit(tx, ctx, 'salary.set', employeeId, { from: fmt(effectiveFrom) });
  }

  async removeSalary(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    await lockPayroll(tx, ctx.tenantId);
    const s = await tx.employeeSalary.findUnique({ where: { id } });
    if (!s) throw new NotFoundException({ code: 'SALARY_NOT_FOUND' });
    await tx.employeeSalary.delete({ where: { id }, select: { id: true } });
    await this.audit(tx, ctx, 'salary.delete', s.employeeId, { from: fmt(s.effectiveFrom) });
  }

  // ---------- advances ----------

  async grantLoan(
    tx: TenantTx,
    ctx: Ctx,
    employeeId: string,
    input: LoanInput,
  ): Promise<{ id: string }> {
    await lockPayroll(tx, ctx.tenantId);
    const e = await this.employees.find(tx, employeeId);
    if (e.endDate) throw new ConflictException({ code: 'EMPLOYEE_ENDED' });
    const { currency } = await companyCountry(tx, ctx.tenantId);
    this.exact(input.amount, currency);
    this.exact(input.installment, currency);
    if (
      compare(input.amount, '0') <= 0 ||
      compare(input.installment, '0') <= 0 ||
      compare(input.installment, input.amount) > 0
    ) {
      throw new BadRequestException({ code: 'INSTALLMENT_INVALID' });
    }
    if (monthEnd(input.startMonth) < input.date) {
      throw new BadRequestException({ code: 'INSTALLMENT_BEFORE_LOAN' });
    }
    await this.checkAccount(tx, input.accountId, 'asset');
    const settings = await this.needSettings(tx, ctx.tenantId);
    const id = crypto.randomUUID();
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: input.date,
      branchId: e.branchId,
      sourceType: 'payroll.loan',
      sourceId: id,
      memo: `Employee advance ${e.code}`,
      lines: [
        { accountId: settings.advancesId, debit: input.amount, description: e.code },
        { accountId: input.accountId, credit: input.amount, description: e.code },
      ],
    });
    await tx.employeeLoan.create({
      data: {
        id,
        date: input.date,
        amount: input.amount,
        installment: input.installment,
        startMonth: input.startMonth,
        memo: input.memo,
        tenantId: ctx.tenantId,
        employeeId,
        advancesAccountId: settings.advancesId,
        journalEntryId: entry.id,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'loan.create', employeeId, { entry: entry.number });
    return { id };
  }

  /** Takes back an advance entered by mistake, before any of it was repaid. */
  async reverseLoan(tx: TenantTx, ctx: Ctx, id: string, reason: string): Promise<void> {
    await lockPayroll(tx, ctx.tenantId);
    const loan = await tx.employeeLoan.findUnique({ where: { id } });
    if (!loan) throw new NotFoundException({ code: 'LOAN_NOT_FOUND' });
    if (loan.reversalEntryId) throw new ConflictException({ code: 'LOAN_REVERSED' });
    const used = await tx.payrollSlipItem.count({ where: { loanId: id, slip: { live: true } } });
    if (used > 0) throw new ConflictException({ code: 'LOAN_IN_PAYROLL' });
    const back = await tx.employeeLoanRepayment.count({
      where: { loanId: id, reversalEntryId: null },
    });
    if (back > 0) throw new ConflictException({ code: 'LOAN_REPAID' });
    const reversalEntryId = await this.mirror(
      tx,
      ctx,
      loan.journalEntryId,
      'payroll.loan_reversal',
      id,
      reason,
    );
    await tx.employeeLoan.update({
      where: { id },
      data: { reversalEntryId },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'loan.reverse', loan.employeeId, { reason });
  }

  /** The employee pays part of an advance back in cash or by bank. */
  async repayLoan(
    tx: TenantTx,
    ctx: Ctx,
    loanId: string,
    input: RepaymentInput,
  ): Promise<{ id: string }> {
    await lockPayroll(tx, ctx.tenantId);
    const loan = await tx.employeeLoan.findUnique({ where: { id: loanId } });
    if (!loan) throw new NotFoundException({ code: 'LOAN_NOT_FOUND' });
    if (loan.reversalEntryId) throw new ConflictException({ code: 'LOAN_REVERSED' });
    if (input.date < loan.date) throw new BadRequestException({ code: 'REPAYMENT_BEFORE_LOAN' });
    const { currency } = await companyCountry(tx, ctx.tenantId);
    this.exact(input.amount, currency);
    if (compare(input.amount, '0') <= 0) throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    await this.checkAccount(tx, input.accountId, 'asset');
    if (input.accountId === loan.advancesAccountId) {
      throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
    }
    const repaid = await this.repaid(tx, [loanId]);
    const left = sub(loan.amount.toFixed(), repaid.get(loanId) ?? '0');
    if (compare(input.amount, left) > 0) {
      throw new ConflictException({ code: 'REPAYMENT_TOO_LARGE' });
    }
    // A payroll awaiting approval has its installment fixed: leave room for it.
    const held = await tx.payrollSlipItem.aggregate({
      where: { loanId, slip: { run: { status: 'pending_approval' } } },
      _sum: { amount: true },
    });
    if (compare(input.amount, sub(left, held._sum.amount?.toFixed() ?? '0')) > 0) {
      throw new ConflictException({ code: 'LOAN_IN_PENDING_PAYROLL' });
    }
    const e = await this.employees.find(tx, loan.employeeId);
    const id = crypto.randomUUID();
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: input.date,
      branchId: e.branchId,
      sourceType: 'payroll.loan_repayment',
      sourceId: id,
      memo: `Advance repayment ${e.code}`,
      lines: [
        { accountId: input.accountId, debit: input.amount, description: e.code },
        { accountId: loan.advancesAccountId, credit: input.amount, description: e.code },
      ],
    });
    await tx.employeeLoanRepayment.create({
      data: {
        id,
        tenantId: ctx.tenantId,
        loanId,
        date: input.date,
        accountId: input.accountId,
        amount: input.amount,
        memo: input.memo,
        journalEntryId: entry.id,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'loan.repay', loan.employeeId, { entry: entry.number });
    return { id };
  }

  async reverseRepayment(tx: TenantTx, ctx: Ctx, id: string, reason: string): Promise<void> {
    await lockPayroll(tx, ctx.tenantId);
    const r = await tx.employeeLoanRepayment.findUnique({ where: { id } });
    if (!r) throw new NotFoundException({ code: 'REPAYMENT_NOT_FOUND' });
    if (r.reversalEntryId) throw new ConflictException({ code: 'REPAYMENT_REVERSED' });
    const loan = await tx.employeeLoan.findUniqueOrThrow({
      where: { id: r.loanId },
      select: { employeeId: true },
    });
    // A final settlement awaiting approval was computed with this money already paid back.
    const pending = await tx.payrollSlip.count({
      where: {
        employeeId: loan.employeeId,
        run: { kind: 'settlement', status: 'pending_approval' },
      },
    });
    if (pending > 0) throw new ConflictException({ code: 'REPAYMENT_IN_PENDING_SETTLEMENT' });
    const reversalEntryId = await this.mirror(
      tx,
      ctx,
      r.journalEntryId,
      'payroll.loan_repayment_reversal',
      id,
      reason,
    );
    await tx.employeeLoanRepayment.update({
      where: { id },
      data: { reversalEntryId },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'loan.repayment_reverse', loan.employeeId, { reason });
  }

  /** What posted payrolls and cash or bank repayments have taken off each advance. */
  async repaid(tx: TenantTx, loanIds: string[]): Promise<Map<string, string>> {
    const slips = await tx.payrollSlipItem.groupBy({
      by: ['loanId'],
      where: { loanId: { in: loanIds }, slip: { run: { status: 'posted' } } },
      _sum: { amount: true },
    });
    const cash = await tx.employeeLoanRepayment.groupBy({
      by: ['loanId'],
      where: { loanId: { in: loanIds }, reversalEntryId: null },
      _sum: { amount: true },
    });
    const out = new Map(slips.map((r) => [r.loanId!, r._sum.amount!.toFixed()]));
    for (const r of cash) {
      out.set(r.loanId, add(out.get(r.loanId) ?? '0', r._sum.amount!.toFixed()));
    }
    return out;
  }

  // ---------- bank transfer file ----------

  /**
   * Who to transfer to for a posted payroll, for a generic bank file (not a certified WPS one).
   * Anyone who cannot or must not be in it is listed in `excluded` with the reason.
   */
  async bankFile(tx: TenantTx, tenantId: string, runId: string) {
    const run = await this.posted(tx, runId);
    const { currency } = await companyCountry(tx, tenantId);
    const slips = await tx.payrollSlip.findMany({
      where: { runId },
      select: {
        net: true,
        deductions: true,
        paymentId: true,
        items: { where: { side: 'earning' }, select: { kind: true, amount: true } },
        employee: {
          select: {
            code: true,
            nameAr: true,
            nationalId: true,
            pay: { select: { payMethod: true, bankName: true, iban: true } },
          },
        },
      },
      orderBy: { employee: { code: 'asc' } },
    });
    const rows = [];
    const excluded = [];
    for (const s of slips) {
      const { code, nameAr, nationalId, pay } = s.employee;
      const iban = pay?.iban?.replace(/\s/g, '').toUpperCase() ?? '';
      const reason = s.paymentId
        ? ('already_paid' as const)
        : s.net.lte(0)
          ? ('nothing_due' as const)
          : pay?.payMethod === 'cash'
            ? ('cash' as const)
            : !iban
              ? ('missing_iban' as const)
              : !validIban(iban)
                ? ('invalid_iban' as const)
                : null;
      if (reason) {
        excluded.push({ code, nameAr, net: s.net.toFixed(), reason });
        continue;
      }
      const of = (match: (kind: string) => boolean) =>
        add('0', ...s.items.filter((i) => match(i.kind)).map((i) => i.amount.toFixed()));
      rows.push({
        code,
        nameAr,
        nationalId: nationalId ?? '',
        bankName: pay?.bankName ?? '',
        iban,
        basic: of((k) => k === 'basic'),
        housing: of((k) => k === 'housing'),
        transport: of((k) => k === 'transport'),
        otherEarnings: of((k) => !['basic', 'housing', 'transport'].includes(k)),
        deductions: s.deductions.toFixed(),
        net: s.net.toFixed(),
      });
    }
    return {
      number: run.number,
      month: fmt(run.month).slice(0, 7),
      currency,
      total: add('0', ...rows.map((r) => r.net)),
      rows,
      excluded,
    };
  }

  // ---------- end of service provision ----------

  /**
   * What posting this run does to the provision: a monthly run adds each person's month when the
   * company has it on; a final settlement releases all that was set aside for the person.
   */
  private async provisionsOf(
    tx: TenantTx,
    tenantId: string,
    run: { month: Date; kind: string },
    settings: { eosProvision: boolean; eosProvisionAccountId: string | null },
    slips: { employeeId: string; costCenterId: string | null }[],
  ) {
    const ids = slips.map((s) => s.employeeId);
    const centre = new Map(slips.map((s) => [s.employeeId, s.costCenterId]));
    if (run.kind === 'settlement') {
      const held = await tx.$queryRaw<{ employeeId: string; accountId: string; amount: string }[]>`
        SELECT p.employee_id AS "employeeId", p.account_id AS "accountId",
               sum(p.amount)::text AS amount
          FROM payroll_provisions p
          JOIN payroll_runs r ON r.id = p.run_id AND r.status = 'posted'
         WHERE p.employee_id = ANY (${ids}::uuid[])
         GROUP BY 1, 2`;
      return held
        .filter((h) => !isZero(h.amount))
        .map((h) => ({ ...h, amount: sub('0', h.amount), costCenterId: centre.get(h.employeeId) }));
    }
    const accountId = settings.eosProvisionAccountId;
    if (!settings.eosProvision || !accountId) return [];
    const { country, currency } = await companyCountry(tx, tenantId);
    const settled = new Set(
      (
        await tx.payrollSlip.findMany({
          where: { employeeId: { in: ids }, run: { kind: 'settlement', status: 'posted' } },
          select: { employeeId: true },
        })
      ).map((s) => s.employeeId),
    );
    const staff = await tx.employee.findMany({
      where: { id: { in: ids.filter((id) => !settled.has(id)) } },
      select: {
        id: true,
        hireDate: true,
        contractType: true,
        salaries: { orderBy: { effectiveFrom: 'desc' } },
      },
    });
    return staff.flatMap((e) => {
      const s = e.salaries.find((x) => x.effectiveFrom <= monthEnd(run.month));
      if (!s) return [];
      const amount = roundToCurrency(
        endOfServiceAccrual({
          country,
          contractType: e.contractType,
          hireDate: e.hireDate,
          month: run.month,
          wage: add(
            s.basic.toFixed(),
            s.housing.toFixed(),
            s.transport.toFixed(),
            s.other.toFixed(),
          ),
        }),
        currency,
      );
      return compare(amount, '0') > 0
        ? [{ employeeId: e.id, accountId, amount, costCenterId: centre.get(e.id) }]
        : [];
    });
  }

  // ---------- payrolls ----------

  /** The month's payroll of a branch. `skipped` names who is not in it, and why. */
  async createMonthly(
    tx: TenantTx,
    ctx: Ctx,
    input: { branchId: string; month: Date; date?: Date },
  ): Promise<{ id: string; skipped: { code: string; reason: string }[] }> {
    await lockPayroll(tx, ctx.tenantId);
    const end = monthEnd(input.month);
    const branch = await tx.branch.findUnique({
      where: { id: input.branchId },
      select: { isActive: true },
    });
    if (!branch?.isActive) throw new BadRequestException({ code: 'BRANCH_NOT_FOUND' });
    const staff = await tx.employee.findMany({
      where: {
        branchId: input.branchId,
        hireDate: { lte: end },
        OR: [{ endDate: null }, { endDate: { gte: input.month } }],
      },
      select: EMPLOYEE_FACTS,
      orderBy: { code: 'asc' },
    });
    const taken = new Set(
      (
        await tx.payrollSlip.findMany({
          where: { month: input.month, live: true, employeeId: { in: staff.map((e) => e.id) } },
          select: { employeeId: true },
        })
      ).map((s) => s.employeeId),
    );
    const skipped: { code: string; reason: string }[] = [];
    const paying = staff.filter((e) => {
      const reason = taken.has(e.id)
        ? 'in_other_run'
        : e.endDate && e.endDate <= end
          ? 'needs_settlement'
          : this.salaryOn(e, end)
            ? null
            : 'no_salary';
      if (reason) skipped.push({ code: e.code, reason });
      return !reason;
    });
    if (paying.length === 0) throw new ConflictException({ code: 'NOBODY_TO_PAY', skipped });
    const run = await tx.payrollRun.create({
      data: {
        tenantId: ctx.tenantId,
        branchId: input.branchId,
        kind: 'monthly',
        month: input.month,
        date: this.dateIn(input.month, input.date ?? end),
        createdBy: ctx.userId,
      },
      select: { id: true, month: true, kind: true },
    });
    await this.writeSlips(tx, ctx, run, paying);
    await this.audit(tx, ctx, 'run.create', run.id, { month: fmt(input.month).slice(0, 7) });
    return { id: run.id, skipped };
  }

  /** The last wage, leave owed, end of service award, less what is left of the advances. */
  async createSettlement(
    tx: TenantTx,
    ctx: Ctx,
    input: { employeeId: string; date?: Date },
  ): Promise<{ id: string }> {
    await lockPayroll(tx, ctx.tenantId);
    const e = await tx.employee.findUnique({
      where: { id: input.employeeId },
      select: { ...EMPLOYEE_FACTS, branchId: true },
    });
    if (!e) throw new NotFoundException({ code: 'EMPLOYEE_NOT_FOUND' });
    if (!e.endDate) throw new ConflictException({ code: 'EMPLOYEE_ACTIVE' });
    if (!this.salaryOn(e, e.endDate)) throw new ConflictException({ code: 'NO_SALARY' });
    if (input.date && input.date < e.endDate) {
      throw new BadRequestException({ code: 'DATE_BEFORE_END' });
    }
    const month = new Date(Date.UTC(e.endDate.getUTCFullYear(), e.endDate.getUTCMonth(), 1));
    const done = await tx.payrollSlip.count({ where: { employeeId: e.id, month, live: true } });
    if (done > 0) throw new ConflictException({ code: 'EMPLOYEE_SETTLED' });
    const draft = await tx.payrollSlip.findFirst({
      where: {
        employeeId: e.id,
        live: true,
        run: { status: { in: ['draft', 'pending_approval'] } },
      },
      select: { month: true },
    });
    if (draft) {
      // The settlement takes what is left of the advances and the year's tax: both must be final.
      throw new ConflictException({
        code: 'EARLIER_PAYROLL_OPEN',
        month: fmt(draft.month).slice(0, 7),
      });
    }
    const run = await tx.payrollRun.create({
      data: {
        tenantId: ctx.tenantId,
        branchId: e.branchId,
        kind: 'settlement',
        month,
        date: input.date ?? e.endDate,
        createdBy: ctx.userId,
      },
      select: { id: true, month: true, kind: true },
    });
    await this.writeSlips(tx, ctx, run, [e]);
    await this.audit(tx, ctx, 'run.settlement', run.id, { employee: e.code });
    return { id: run.id };
  }

  async updateSlip(
    tx: TenantTx,
    ctx: Ctx,
    runId: string,
    slipId: string,
    input: SlipInputs,
  ): Promise<void> {
    await lockPayroll(tx, ctx.tenantId);
    const run = await this.draft(tx, runId);
    const slip = await tx.payrollSlip.findFirst({
      where: { id: slipId, runId },
      select: { employeeId: true, ...SLIP_INPUTS },
    });
    if (!slip) throw new NotFoundException({ code: 'SLIP_NOT_FOUND' });
    const { currency } = await companyCountry(tx, ctx.tenantId);
    for (const v of [input.bonus, input.penalty, input.endOfService]) {
      if (v) this.exact(v, currency);
    }
    if (run.kind !== 'settlement' && (input.endOfService || input.leaveDays)) {
      throw new BadRequestException({ code: 'SETTLEMENT_ONLY' });
    }
    await tx.payrollSlip.update({ where: { id: slipId }, data: input, select: { id: true } });
    await this.recalculate(tx, ctx, runId, slip.employeeId);
  }

  /** Leaves someone out of this payroll; an empty one has no reason to stay. */
  async removeSlip(tx: TenantTx, ctx: Ctx, runId: string, slipId: string): Promise<void> {
    await lockPayroll(tx, ctx.tenantId);
    await this.draft(tx, runId);
    const slips = await tx.payrollSlip.findMany({ where: { runId }, select: { id: true } });
    if (!slips.some((s) => s.id === slipId)) {
      throw new NotFoundException({ code: 'SLIP_NOT_FOUND' });
    }
    if (slips.length === 1) throw new ConflictException({ code: 'LAST_SLIP' });
    await tx.payrollSlip.delete({ where: { id: slipId }, select: { id: true } });
  }

  async removeDraft(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    await lockPayroll(tx, ctx.tenantId);
    await this.draft(tx, id);
    await tx.payrollRun.delete({ where: { id }, select: { id: true } });
    await this.audit(tx, ctx, 'run.delete', id, {});
  }

  /** Works a draft out again from today's salaries, leave and advances, keeping what was typed. */
  async recalculate(tx: TenantTx, ctx: Ctx, runId: string, employeeId?: string): Promise<void> {
    await lockPayroll(tx, ctx.tenantId);
    const run = await this.draft(tx, runId);
    const slips = await tx.payrollSlip.findMany({
      where: { runId, ...(employeeId ? { employeeId } : {}) },
      select: { id: true, employeeId: true, ...SLIP_INPUTS },
    });
    const staff = await tx.employee.findMany({
      where: { id: { in: slips.map((s) => s.employeeId) } },
      select: EMPLOYEE_FACTS,
    });
    const byEmployee = new Map(slips.map((s) => [s.employeeId, s]));
    const results = await this.workOut(tx, ctx.tenantId, run, staff, byEmployee);
    await tx.payrollSlipItem.deleteMany({ where: { slipId: { in: slips.map((s) => s.id) } } });
    for (const e of staff) {
      const slip = byEmployee.get(e.id)!;
      await tx.payrollSlip.update({
        where: { id: slip.id },
        data: { costCenterId: e.costCenterId, ...figures(results.get(e.id)!) },
        select: { id: true },
      });
    }
    await this.writeItems(tx, ctx, new Map(slips.map((s) => [s.employeeId, s.id])), results);
  }

  /** Post now, or send for approval when a company policy covers it. */
  async postOrSubmit(tx: TenantTx, ctx: Ctx, id: string) {
    await lockPayroll(tx, ctx.tenantId);
    const run = await this.draft(tx, id);
    await this.needSettings(tx, ctx.tenantId);
    await this.refuseStale(tx, ctx, run);
    const total = await tx.payrollSlip.aggregate({
      where: { runId: id },
      _sum: { gross: true, employerCost: true },
    });
    const { currency } = await companyCountry(tx, ctx.tenantId);
    const res = await this.approvals.submit(tx, {
      tenantId: ctx.tenantId,
      docType: PAYROLL_DOC,
      docId: id,
      facts: {
        amount: add(total._sum.gross!.toFixed(), total._sum.employerCost!.toFixed()),
        currency,
        branchId: run.branchId,
      },
      requestedBy: ctx.userId,
    });
    if (res.status === 'pending') {
      await tx.payrollRun.update({
        where: { id },
        data: { status: 'pending_approval' },
        select: { id: true },
      });
      return { status: 'pending_approval' as const, requestId: res.requestId! };
    }
    return { status: 'posted' as const, number: await this.post(tx, ctx, id) };
  }

  private async post(tx: TenantTx, ctx: Ctx, id: string): Promise<string> {
    await lockPayroll(tx, ctx.tenantId);
    const run = await tx.payrollRun.findUnique({ where: { id } });
    if (!run) throw new NotFoundException({ code: 'RUN_NOT_FOUND' });
    if (run.status !== 'draft' && run.status !== 'pending_approval') {
      throw new ConflictException({ code: 'RUN_NOT_OPEN' });
    }
    const settings = await this.needSettings(tx, ctx.tenantId);
    const slips = await tx.payrollSlip.findMany({
      where: { runId: id },
      select: {
        employeeId: true,
        costCenterId: true,
        net: true,
        items: { select: { side: true, kind: true, amount: true, loanId: true } },
      },
    });
    if (slips.some((s) => s.net.isNegative()))
      throw new ConflictException({ code: 'NEGATIVE_NET' });
    const items = slips.flatMap((s) => s.items);
    const loans = new Map(
      (
        await tx.employeeLoan.findMany({
          where: { id: { in: items.flatMap((i) => (i.loanId ? [i.loanId] : [])) } },
          select: { id: true, amount: true, advancesAccountId: true, reversalEntryId: true },
        })
      ).map((l) => [l.id, l]),
    );
    // The figures were set when it was sent for approval; the advances may have moved since.
    const repaid = await this.repaid(tx, [...loans.keys()]);
    for (const i of items.filter((x) => x.loanId)) {
      const loan = loans.get(i.loanId!)!;
      const left = sub(loan.amount.toFixed(), repaid.get(loan.id) ?? '0');
      if (loan.reversalEntryId || compare(i.amount.toFixed(), left) > 0) {
        throw new ConflictException({ code: 'PAYROLL_STALE' });
      }
    }

    // One line per account and cost centre: who earns what stays in the payroll.
    const sums = new Map<string, { accountId: string; costCenterId?: string; amount: string }>();
    const book = (accountId: string, debit: string, costCenterId?: string | null) => {
      const key = `${accountId}:${costCenterId ?? ''}`;
      const line = sums.get(key) ?? {
        accountId,
        ...(costCenterId ? { costCenterId } : {}),
        amount: '0',
      };
      line.amount = add(line.amount, debit);
      sums.set(key, line);
    };
    for (const s of slips) {
      for (const i of s.items) {
        const amount = i.amount.toFixed();
        const credit = sub('0', amount);
        if (i.side === 'employer') {
          book(settings.insuranceExpenseId, amount, s.costCenterId);
          book(settings.insurancePayableId, credit);
        } else if (i.side === 'earning') {
          const account =
            i.kind === 'end_of_service' ? settings.endOfServiceExpenseId : settings.salaryExpenseId;
          book(account, amount, s.costCenterId);
        } else if (i.kind === 'insurance') book(settings.insurancePayableId, credit);
        else if (i.kind === 'tax' || i.kind === 'martyrs_fund') {
          if (!settings.taxPayableId) throw new ConflictException({ code: 'TAX_ACCOUNT_REQUIRED' });
          book(settings.taxPayableId, credit);
        } else if (i.kind === 'loan') book(loans.get(i.loanId!)!.advancesAccountId, credit);
        // Days not worked and penalties make the wage bill smaller.
        else book(settings.salaryExpenseId, credit, s.costCenterId);
      }
      book(settings.salariesPayableId, sub('0', s.net.toFixed()));
    }
    const provisions = await this.provisionsOf(tx, ctx.tenantId, run, settings, slips);
    for (const p of provisions) {
      book(settings.endOfServiceExpenseId, p.amount, p.costCenterId);
      book(p.accountId, sub('0', p.amount));
    }
    const lines: LineInput[] = [...sums.values()]
      .filter((l) => !isZero(l.amount))
      .map(({ amount, ...l }) =>
        compare(amount, '0') > 0 ? { ...l, debit: amount } : { ...l, credit: sub('0', amount) },
      );
    if (lines.length === 0) throw new ConflictException({ code: 'EMPTY_PAYROLL' });
    const branch = await tx.branch.findUniqueOrThrow({
      where: { id: run.branchId },
      select: { code: true },
    });
    const month = fmt(run.month).slice(0, 7);
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: run.date,
      branchId: run.branchId,
      sourceType: PAYROLL_DOC,
      sourceId: id,
      memo: run.kind === 'settlement' ? `Final settlement ${month}` : `Payroll ${month}`,
      lines,
    });
    const number = await nextSalesNumber(
      tx,
      ctx.tenantId,
      run.branchId,
      branch.code,
      'PAYR',
      run.date.getUTCFullYear(),
    );
    await tx.payrollRun.update({
      where: { id },
      data: {
        status: 'posted',
        number,
        journalEntryId: entry.id,
        payableAccountId: settings.salariesPayableId,
        postedBy: ctx.userId,
        postedAt: new Date(),
      },
      select: { id: true },
    });
    if (provisions.length > 0) {
      await tx.payrollProvision.createMany({
        data: provisions.map(({ employeeId, accountId, amount }) => ({
          tenantId: ctx.tenantId,
          runId: id,
          employeeId,
          accountId,
          amount,
        })),
      });
    }
    await this.audit(tx, ctx, 'run.post', id, { number, journalNumber: entry.number });
    return number;
  }

  /** Undoes a posted payroll on its own date, so the month can be made again. */
  async reverse(tx: TenantTx, ctx: Ctx, id: string, reason: string): Promise<void> {
    await lockPayroll(tx, ctx.tenantId);
    const run = await this.posted(tx, id);
    const paid = await tx.payrollPayment.count({ where: { runId: id, reversalEntryId: null } });
    if (paid > 0) throw new ConflictException({ code: 'RUN_PAID' });
    const staff = await tx.payrollSlip.findMany({
      where: { runId: id },
      select: { employeeId: true },
    });
    // Later months were worked out from this one's tax and advances.
    const next = await tx.payrollSlip.findFirst({
      where: {
        employeeId: { in: staff.map((s) => s.employeeId) },
        live: true,
        month: { gt: run.month },
      },
      select: { month: true },
      orderBy: { month: 'desc' },
    });
    if (next) {
      throw new ConflictException({ code: 'LATER_PAYROLL', month: fmt(next.month).slice(0, 7) });
    }
    const reversalEntryId = await this.mirror(
      tx,
      ctx,
      run.journalEntryId!,
      'payroll.run_reversal',
      id,
      reason,
    );
    await tx.payrollRun.update({
      where: { id },
      data: { status: 'reversed', reversalEntryId, reversalReason: reason },
      select: { id: true },
    });
    await tx.payrollSlip.updateMany({ where: { runId: id }, data: { live: false } });
    await this.audit(tx, ctx, 'run.reverse', id, { number: run.number, reason });
  }

  /** Pays the people named, or everyone not paid yet, from one cash or bank account. */
  async pay(
    tx: TenantTx,
    ctx: Ctx,
    runId: string,
    input: { date: Date; accountId: string; slipIds?: string[] },
  ): Promise<{ id: string }> {
    await lockPayroll(tx, ctx.tenantId);
    const run = await this.posted(tx, runId);
    await this.checkAccount(tx, input.accountId, 'asset');
    const wanted = input.slipIds && [...new Set(input.slipIds)];
    const slips = await tx.payrollSlip.findMany({
      where: {
        runId,
        paymentId: null,
        net: { gt: 0 },
        ...(wanted ? { id: { in: wanted } } : {}),
      },
      select: { id: true, net: true },
    });
    if (slips.length === 0 || (wanted && slips.length !== wanted.length)) {
      throw new ConflictException({ code: 'ALREADY_PAID' });
    }
    const amount = add('0', ...slips.map((s) => s.net.toFixed()));
    const id = crypto.randomUUID();
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: input.date,
      branchId: run.branchId,
      sourceType: 'payroll.payment',
      sourceId: id,
      memo: `Payment of ${run.number}`,
      lines: [
        { accountId: run.payableAccountId!, debit: amount },
        { accountId: input.accountId, credit: amount },
      ],
    });
    await tx.payrollPayment.create({
      data: {
        id,
        tenantId: ctx.tenantId,
        runId,
        date: input.date,
        accountId: input.accountId,
        amount,
        journalEntryId: entry.id,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await tx.payrollSlip.updateMany({
      where: { id: { in: slips.map((s) => s.id) } },
      data: { paymentId: id },
    });
    await this.audit(tx, ctx, 'run.pay', runId, {
      number: run.number,
      journalNumber: entry.number,
    });
    return { id };
  }

  async reversePayment(tx: TenantTx, ctx: Ctx, id: string, reason: string): Promise<void> {
    await lockPayroll(tx, ctx.tenantId);
    const p = await tx.payrollPayment.findUnique({ where: { id } });
    if (!p) throw new NotFoundException({ code: 'PAYMENT_NOT_FOUND' });
    if (p.reversalEntryId) throw new ConflictException({ code: 'PAYMENT_REVERSED' });
    const reversalEntryId = await this.mirror(
      tx,
      ctx,
      p.journalEntryId,
      'payroll.payment_reversal',
      id,
      reason,
    );
    await tx.payrollPayment.update({
      where: { id },
      data: { reversalEntryId },
      select: { id: true },
    });
    await tx.payrollSlip.updateMany({ where: { paymentId: id }, data: { paymentId: null } });
    await this.audit(tx, ctx, 'run.payment_reverse', p.runId, { reason });
  }

  // ---------- internals ----------

  private salaryOn(e: EmployeeFacts, day: Date) {
    return e.salaries.find((s) => s.effectiveFrom <= day);
  }

  /** Every person's figures for the run, from what is on file now. */
  private async workOut(
    tx: TenantTx,
    tenantId: string,
    run: { month: Date; kind: string },
    staff: EmployeeFacts[],
    inputs: Map<string, StoredInputs>,
  ): Promise<Map<string, SlipResult>> {
    const { country, currency } = await companyCountry(tx, tenantId);
    const end = monthEnd(run.month);
    const repaid = await this.repaid(
      tx,
      staff.flatMap((e) => e.loans.map((l) => l.id)),
    );
    const soFar = await this.yearSoFar(
      tx,
      country,
      run.month,
      staff.map((e) => e.id),
    );
    const settling = run.kind === 'settlement';
    const balances = settling
      ? await this.employees.balances(tx, country, staff, end)
      : new Map<string, string>();
    return new Map(
      staff.map((e) => {
        const input = inputs.get(e.id);
        const lastDay = e.endDate && e.endDate < end ? e.endDate : end;
        const s = this.salaryOn(e, lastDay);
        if (!s) throw new ConflictException({ code: 'NO_SALARY', employee: e.code });
        const wage = {
          basic: s.basic.toFixed(),
          housing: s.housing.toFixed(),
          transport: s.transport.toFixed(),
          other: s.other.toFixed(),
        };
        const balance = balances.get(e.id) ?? '0';
        const result = calculateSlip({
          country,
          currency,
          month: run.month,
          hireDate: e.hireDate,
          endDate: e.endDate,
          wage,
          scheme: e.pay?.insuranceScheme ?? 'none',
          insuredWage: e.pay?.insuredWage?.toFixed() ?? null,
          raisedExemption: e.pay?.raisedTaxExemption ?? false,
          leaveDaysLost: daysLost(e.leaves, run.month, lastDay),
          yearSoFar: soFar.get(e.id) ?? { income: '0', days: 0, withheld: '0' },
          loans: e.loans
            .filter((l) => settling || l.startMonth <= run.month)
            .map((l) => {
              const left = sub(l.amount.toFixed(), repaid.get(l.id) ?? '0');
              const due = l.installment.toFixed();
              return { id: l.id, due: settling || compare(due, left) > 0 ? left : due };
            })
            .filter((l) => compare(l.due, '0') > 0),
          inputs: {
            absenceDays: input?.absenceDays.toFixed() ?? '0',
            overtimeHours: input?.overtimeHours.toFixed() ?? '0',
            nightHours: input?.nightHours.toFixed() ?? '0',
            bonus: input?.bonus.toFixed() ?? '0',
            penalty: input?.penalty.toFixed() ?? '0',
            insuranceDue: input?.insuranceDue ?? null,
          },
          settlement: settling
            ? {
                leaveDays:
                  input?.leaveDays?.toFixed() ?? (compare(balance, '0') > 0 ? balance : '0'),
                endOfService:
                  input?.endOfService?.toFixed() ??
                  endOfService({
                    country,
                    reason: e.endReason!,
                    contractType: e.contractType,
                    hireDate: e.hireDate,
                    endDate: e.endDate!,
                    wage: add(wage.basic, wage.housing, wage.transport, wage.other),
                  }),
              }
            : null,
        });
        return [e.id, result];
      }),
    );
  }

  /** Egypt taxes the year as it builds up: what earlier posted months earned and withheld. */
  private async yearSoFar(tx: TenantTx, country: Country, month: Date, ids: string[]) {
    const out = new Map<string, { income: string; days: number; withheld: string }>();
    if (country !== 'EG') return out;
    const slips = await tx.payrollSlip.findMany({
      where: {
        employeeId: { in: ids },
        run: { status: 'posted' },
        month: { gte: new Date(Date.UTC(month.getUTCFullYear(), 0, 1)), lt: month },
      },
      select: {
        employeeId: true,
        taxable: true,
        taxDays: true,
        items: { where: { kind: 'tax' }, select: { amount: true } },
      },
    });
    for (const s of slips) {
      const t = out.get(s.employeeId) ?? { income: '0', days: 0, withheld: '0' };
      out.set(s.employeeId, {
        income: add(t.income, s.taxable.toFixed()),
        days: t.days + s.taxDays,
        withheld: add(t.withheld, ...s.items.map((i) => i.amount.toFixed())),
      });
    }
    return out;
  }

  private async writeSlips(
    tx: TenantTx,
    ctx: Ctx,
    run: { id: string; month: Date; kind: string },
    staff: EmployeeFacts[],
  ): Promise<void> {
    const results = await this.workOut(tx, ctx.tenantId, run, staff, new Map());
    const ids = new Map(staff.map((e) => [e.id, crypto.randomUUID() as string]));
    await tx.payrollSlip.createMany({
      data: staff.map((e) => ({
        id: ids.get(e.id)!,
        tenantId: ctx.tenantId,
        runId: run.id,
        employeeId: e.id,
        month: run.month,
        costCenterId: e.costCenterId,
        ...figures(results.get(e.id)!),
      })),
    });
    await this.writeItems(tx, ctx, ids, results);
  }

  private async writeItems(
    tx: TenantTx,
    ctx: Ctx,
    slipIds: Map<string, string>,
    results: Map<string, SlipResult>,
  ): Promise<void> {
    await tx.payrollSlipItem.createMany({
      data: [...results].flatMap(([employeeId, r]) =>
        r.items.map((i, n) => ({
          ...i,
          tenantId: ctx.tenantId,
          slipId: slipIds.get(employeeId)!,
          lineNo: n + 1,
        })),
      ),
    });
  }

  /** What a person checked is what gets posted: anything that moved since asks for a new look. */
  private async refuseStale(
    tx: TenantTx,
    ctx: Ctx,
    run: { id: string; month: Date; kind: string },
  ): Promise<void> {
    const slips = await tx.payrollSlip.findMany({
      where: { runId: run.id },
      select: {
        employeeId: true,
        net: true,
        gross: true,
        employerCost: true,
        costCenterId: true,
        ...SLIP_INPUTS,
      },
    });
    const staff = await tx.employee.findMany({
      where: { id: { in: slips.map((s) => s.employeeId) } },
      select: EMPLOYEE_FACTS,
    });
    const now = await this.workOut(
      tx,
      ctx.tenantId,
      run,
      staff,
      new Map(slips.map((s) => [s.employeeId, s])),
    );
    const centre = new Map(staff.map((e) => [e.id, e.costCenterId]));
    const end = monthEnd(run.month);
    const stale = slips.some((s) => {
      const r = now.get(s.employeeId)!;
      return (
        compare(r.net, s.net.toFixed()) !== 0 ||
        compare(r.gross, s.gross.toFixed()) !== 0 ||
        compare(r.employerCost, s.employerCost.toFixed()) !== 0 ||
        centre.get(s.employeeId) !== s.costCenterId
      );
    });
    // Someone who left meanwhile is paid by a settlement, and one who came back is not.
    const wrongKind = staff.some(
      (e) => Boolean(e.endDate && e.endDate <= end) !== (run.kind === 'settlement'),
    );
    if (stale || wrongKind) throw new ConflictException({ code: 'PAYROLL_STALE' });
    if ([...now.values()].some((r) => r.warnings.includes('NEGATIVE_NET'))) {
      throw new ConflictException({ code: 'NEGATIVE_NET' });
    }
  }

  private async draft(tx: TenantTx, id: string) {
    const run = await tx.payrollRun.findUnique({ where: { id } });
    if (!run) throw new NotFoundException({ code: 'RUN_NOT_FOUND' });
    if (run.status === 'pending_approval') throw new ConflictException({ code: 'RUN_PENDING' });
    if (run.status !== 'draft') throw new ConflictException({ code: 'RUN_NOT_OPEN' });
    return run;
  }

  private async posted(tx: TenantTx, id: string) {
    const run = await tx.payrollRun.findUnique({ where: { id } });
    if (!run) throw new NotFoundException({ code: 'RUN_NOT_FOUND' });
    if (run.status !== 'posted') throw new ConflictException({ code: 'RUN_NOT_POSTED' });
    return run;
  }

  /** The entry belongs to the month it pays for. */
  private dateIn(month: Date, date: Date): Date {
    if (date < month || date > monthEnd(month)) {
      throw new BadRequestException({ code: 'DATE_OUTSIDE_MONTH' });
    }
    return date;
  }

  private async needSettings(tx: TenantTx, tenantId: string) {
    const s = await tx.payrollSettings.findUnique({ where: { tenantId } });
    if (!s) throw new ConflictException({ code: 'PAYROLL_SETTINGS_MISSING' });
    return s;
  }

  private async checkAccount(tx: TenantTx, id: string, type: string): Promise<void> {
    const a = await tx.account.findUnique({
      where: { id },
      select: { type: true, isActive: true, isPostable: true, controlKind: true },
    });
    if (!a?.isActive || !a.isPostable || a.controlKind || a.type !== type) {
      throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
    }
  }

  private exact(v: string, currency: string): void {
    if (compare(v, roundToCurrency(v, currency)) !== 0) {
      throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    }
  }

  /** Posts the opposite of an entry, on the same day, accounts and cost centres. */
  private async mirror(
    tx: TenantTx,
    ctx: Ctx,
    entryId: string,
    sourceType: string,
    sourceId: string,
    reason: string,
  ): Promise<string> {
    const e = await tx.journalEntry.findUniqueOrThrow({
      where: { id: entryId },
      select: { date: true, branchId: true, lines: { orderBy: { lineNo: 'asc' } } },
    });
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: e.date,
      branchId: e.branchId,
      sourceType,
      sourceId,
      memo: reason,
      lines: e.lines.map((l) => ({
        accountId: l.accountId,
        debit: l.credit.toFixed(),
        credit: l.debit.toFixed(),
        currency: l.currency,
        fxRate: l.fxRate.toFixed(),
        costCenterId: l.costCenterId ?? undefined,
        description: l.description ?? undefined,
      })),
    });
    return entry.id;
  }

  private audit(tx: TenantTx, ctx: Ctx, action: string, entityId: string, after: object) {
    return writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: `payroll.${action}`,
      entity: action.startsWith('run.') ? 'payroll_run' : 'employee',
      entityId,
      after: after as Prisma.InputJsonValue,
    });
  }
}

const figures = (r: SlipResult) => ({
  gross: r.gross,
  deductions: r.deductions,
  net: r.net,
  employerCost: r.employerCost,
  taxable: r.taxable,
  taxDays: r.taxDays,
  warnings: r.warnings as string[],
});
