import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { add, sub } from '@trova/money';
import { DateOnly, fmt, toDate } from '../accounting/dates.js';
import { SessionGuard } from '../auth/session.guard.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { PayrollService } from './payroll.service.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const uuid = z.string().uuid();
const money = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/);
const Month = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/);
const monthStart = (m: string) => toDate(`${m}-01`);

const SettingsBody = z.strictObject({
  salaryExpenseId: uuid,
  insuranceExpenseId: uuid,
  endOfServiceExpenseId: uuid,
  salariesPayableId: uuid,
  insurancePayableId: uuid,
  taxPayableId: uuid.nullable().default(null),
  advancesId: uuid,
  eosProvision: z.boolean().optional(),
  eosProvisionAccountId: uuid.nullable().optional(),
});
const RepaymentBody = z.strictObject({
  date: DateOnly,
  amount: money,
  accountId: uuid,
  memo: text(300).nullable().default(null),
});
export const PayBody = z.strictObject({
  insuranceScheme: z.enum(['none', 'sa_old', 'sa_new', 'sa_expat', 'eg']),
  insuredWage: money
    .refine((v) => Number(v) > 0)
    .nullable()
    .default(null),
  raisedTaxExemption: z.boolean().default(false),
  payMethod: z.enum(['bank', 'cash']).default('bank'),
  bankName: text(100).nullable().default(null),
  iban: z
    .string()
    .transform((v) => v.replace(/\s/g, '').toUpperCase())
    .pipe(z.string().regex(/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/))
    .nullable()
    .default(null),
});
export const SalaryBody = z.strictObject({
  effectiveFrom: DateOnly,
  basic: money,
  housing: money.default('0'),
  transport: money.default('0'),
  other: money.default('0'),
});
const LoanBody = z.strictObject({
  date: DateOnly,
  amount: money,
  installment: money,
  startMonth: Month,
  accountId: uuid,
  memo: text(300).nullable().default(null),
});
const ReasonBody = z.strictObject({ reason: text(500) });
const RunBody = z.strictObject({ branchId: uuid, month: Month, date: DateOnly.optional() });
const SettlementBody = z.strictObject({ employeeId: uuid, date: DateOnly.optional() });
const SlipPatch = z
  .strictObject({
    absenceDays: z.string().regex(/^(\d|[12]\d|3[01])(\.\d{1,2})?$/),
    overtimeHours: z.string().regex(/^\d{1,3}(\.\d{1,2})?$/),
    nightHours: z.string().regex(/^\d{1,3}(\.\d{1,2})?$/),
    bonus: money,
    penalty: money,
    note: text(500).nullable(),
    insuranceDue: z.boolean().nullable(),
    endOfService: money.nullable(),
    leaveDays: z
      .string()
      .regex(/^\d{1,4}(\.\d{1,2})?$/)
      .nullable(),
  })
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const PaymentBody = z.strictObject({
  date: DateOnly,
  accountId: uuid,
  slipIds: z.array(uuid).min(1).max(2000).optional(),
});
const RunsQuery = z.strictObject({ limit: z.coerce.number().int().min(1).max(200).default(60) });

/** A payroll of a few hundred people writes thousands of rows in one transaction. */
const LONG = { timeout: 60_000 };

@Controller('payroll')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('payroll')
export class PayrollController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly payroll: PayrollService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext(this.ctx(req), fn, LONG);
  }

  private ctx(req: AuthzRequest) {
    return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
  }

  // ---------- accounts ----------

  @Get('settings')
  @RequirePermission('payroll.runs.view')
  async settings(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.payroll.settings(tx, req.auth!.tenantId!));
  }

  @Put('settings')
  @RequirePermission('payroll.settings.manage')
  async saveSettings(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SettingsBody)) body: z.infer<typeof SettingsBody>,
  ) {
    await this.inTenant(req, (tx) => this.payroll.saveSettings(tx, this.ctx(req), body));
    return body;
  }

  // ---------- what people earn ----------

  @Get('employees')
  @RequirePermission('payroll.runs.view')
  async employees(@Req() req: AuthzRequest) {
    const today = toDate(new Date().toISOString().slice(0, 10));
    return this.inTenant(req, async (tx) => {
      const rows = await tx.employee.findMany({
        select: {
          id: true,
          code: true,
          nameAr: true,
          branchId: true,
          department: true,
          endDate: true,
          pay: { select: { insuranceScheme: true, payMethod: true, iban: true } },
          salaries: { orderBy: { effectiveFrom: 'desc' } },
          loans: { where: { reversalEntryId: null }, select: { id: true, amount: true } },
          slips: {
            where: { live: true, run: { kind: 'settlement' } },
            select: { runId: true },
          },
        },
        orderBy: { code: 'asc' },
      });
      const repaid = await this.payroll.repaid(
        tx,
        rows.flatMap((e) => e.loans.map((l) => l.id)),
      );
      return rows.map(({ salaries, loans, slips, pay, endDate, ...e }) => {
        // Someone starting next month has a salary too, just not yet.
        const s = salaries.find((x) => x.effectiveFrom <= today) ?? salaries.at(-1);
        return {
          ...e,
          endDate: endDate ? fmt(endDate) : null,
          settlementId: slips[0]?.runId ?? null,
          wage: s
            ? add(s.basic.toFixed(), s.housing.toFixed(), s.transport.toFixed(), s.other.toFixed())
            : null,
          insuranceScheme: pay?.insuranceScheme ?? null,
          payMethod: pay?.payMethod ?? null,
          hasIban: Boolean(pay?.iban),
          owes: add('0', ...loans.map((l) => sub(l.amount.toFixed(), repaid.get(l.id) ?? '0'))),
        };
      });
    });
  }

  @Get('employees/:id')
  @RequirePermission('payroll.runs.view')
  async employee(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, async (tx) => {
      const e = await tx.employee.findUnique({
        where: { id },
        select: {
          code: true,
          nameAr: true,
          jobTitle: true,
          hireDate: true,
          endDate: true,
          pay: true,
          salaries: { orderBy: { effectiveFrom: 'desc' } },
          loans: { orderBy: { date: 'desc' } },
          slips: {
            where: { live: true },
            select: {
              id: true,
              runId: true,
              month: true,
              gross: true,
              deductions: true,
              net: true,
              paymentId: true,
              run: { select: { status: true, kind: true, number: true } },
            },
            orderBy: { month: 'desc' },
          },
        },
      });
      if (!e) throw new NotFoundException({ code: 'EMPLOYEE_NOT_FOUND' });
      const repaid = await this.payroll.repaid(
        tx,
        e.loans.map((l) => l.id),
      );
      const repayments = await tx.employeeLoanRepayment.findMany({
        where: { loanId: { in: e.loans.map((l) => l.id) } },
        orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
      });
      return {
        code: e.code,
        nameAr: e.nameAr,
        jobTitle: e.jobTitle,
        hireDate: fmt(e.hireDate),
        endDate: e.endDate ? fmt(e.endDate) : null,
        pay: e.pay && {
          insuranceScheme: e.pay.insuranceScheme,
          insuredWage: e.pay.insuredWage?.toFixed() ?? null,
          raisedTaxExemption: e.pay.raisedTaxExemption,
          payMethod: e.pay.payMethod,
          bankName: e.pay.bankName,
          iban: e.pay.iban,
        },
        salaries: e.salaries.map((s) => ({
          id: s.id,
          effectiveFrom: fmt(s.effectiveFrom),
          basic: s.basic.toFixed(),
          housing: s.housing.toFixed(),
          transport: s.transport.toFixed(),
          other: s.other.toFixed(),
        })),
        loans: e.loans.map((l) => ({
          id: l.id,
          date: fmt(l.date),
          amount: l.amount.toFixed(),
          installment: l.installment.toFixed(),
          startMonth: fmt(l.startMonth).slice(0, 7),
          memo: l.memo,
          left: l.reversalEntryId ? '0' : sub(l.amount.toFixed(), repaid.get(l.id) ?? '0'),
          reversed: l.reversalEntryId !== null,
          repayments: repayments
            .filter((p) => p.loanId === l.id)
            .map((p) => ({
              id: p.id,
              date: fmt(p.date),
              amount: p.amount.toFixed(),
              reversed: p.reversalEntryId !== null,
            })),
        })),
        slips: e.slips.map(({ run, paymentId, ...s }) => ({
          ...s,
          month: fmt(s.month).slice(0, 7),
          gross: s.gross.toFixed(),
          deductions: s.deductions.toFixed(),
          net: s.net.toFixed(),
          status: run.status,
          kind: run.kind,
          number: run.number,
          paid: paymentId !== null,
        })),
      };
    });
  }

  @Put('employees/:id')
  @RequirePermission('payroll.runs.manage')
  async savePay(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(PayBody)) body: z.infer<typeof PayBody>,
  ) {
    await this.inTenant(req, (tx) => this.payroll.savePay(tx, this.ctx(req), id, body));
    return { id };
  }

  @Post('employees/:id/salaries')
  @HttpCode(200)
  @RequirePermission('payroll.runs.manage')
  async setSalary(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(SalaryBody)) body: z.infer<typeof SalaryBody>,
  ) {
    await this.inTenant(req, (tx) =>
      this.payroll.setSalary(tx, this.ctx(req), id, {
        ...body,
        effectiveFrom: toDate(body.effectiveFrom),
      }),
    );
    return { id };
  }

  @Delete('salaries/:id')
  @HttpCode(204)
  @RequirePermission('payroll.runs.manage')
  async removeSalary(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.inTenant(req, (tx) => this.payroll.removeSalary(tx, this.ctx(req), id));
  }

  /** Money leaves the company here, so it takes the permission that pays payrolls. */
  @Post('employees/:id/loans')
  @HttpCode(201)
  @RequirePermission('payroll.runs.post')
  async grantLoan(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(LoanBody)) body: z.infer<typeof LoanBody>,
  ) {
    return this.inTenant(req, (tx) =>
      this.payroll.grantLoan(tx, this.ctx(req), id, {
        ...body,
        date: toDate(body.date),
        startMonth: monthStart(body.startMonth),
      }),
    );
  }

  @Post('loans/:id/reverse')
  @HttpCode(200)
  @RequirePermission('payroll.runs.post')
  async reverseLoan(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ReasonBody)) body: z.infer<typeof ReasonBody>,
  ) {
    await this.inTenant(req, (tx) => this.payroll.reverseLoan(tx, this.ctx(req), id, body.reason));
    return { id };
  }

  /** Money comes in here, so it takes the same permission as paying it out. */
  @Post('loans/:id/repayments')
  @HttpCode(201)
  @RequirePermission('payroll.runs.post')
  async repayLoan(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(RepaymentBody)) body: z.infer<typeof RepaymentBody>,
  ) {
    return this.inTenant(req, (tx) =>
      this.payroll.repayLoan(tx, this.ctx(req), id, { ...body, date: toDate(body.date) }),
    );
  }

  @Post('loan-repayments/:id/reverse')
  @HttpCode(200)
  @RequirePermission('payroll.runs.post')
  async reverseRepayment(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ReasonBody)) body: z.infer<typeof ReasonBody>,
  ) {
    await this.inTenant(req, (tx) =>
      this.payroll.reverseRepayment(tx, this.ctx(req), id, body.reason),
    );
    return { id };
  }

  // ---------- payrolls ----------

  @Get('runs')
  @RequirePermission('payroll.runs.view')
  async runs(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(RunsQuery)) q: z.infer<typeof RunsQuery>,
  ) {
    return this.inTenant(req, async (tx) => {
      const rows = await tx.payrollRun.findMany({
        select: {
          id: true,
          number: true,
          kind: true,
          month: true,
          branchId: true,
          status: true,
          slips: {
            select: {
              net: true,
              employerCost: true,
              gross: true,
              paymentId: true,
              employee: { select: { nameAr: true } },
            },
          },
        },
        orderBy: [{ month: 'desc' }, { createdAt: 'desc' }],
        take: q.limit,
      });
      return rows.map(({ slips, ...r }) => ({
        ...r,
        month: fmt(r.month).slice(0, 7),
        employee: r.kind === 'settlement' ? (slips[0]?.employee.nameAr ?? null) : null,
        people: slips.length,
        net: add('0', ...slips.map((s) => s.net.toFixed())),
        cost: add('0', ...slips.flatMap((s) => [s.gross.toFixed(), s.employerCost.toFixed()])),
        unpaid: add('0', ...slips.filter((s) => !s.paymentId).map((s) => s.net.toFixed())),
      }));
    });
  }

  @Get('runs/:id')
  @RequirePermission('payroll.runs.view')
  async run(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, async (tx) => {
      const r = await tx.payrollRun.findUnique({
        where: { id },
        select: {
          id: true,
          number: true,
          kind: true,
          month: true,
          date: true,
          branchId: true,
          status: true,
          journalEntryId: true,
          reversalReason: true,
          payments: { orderBy: { createdAt: 'asc' } },
          slips: {
            include: {
              items: { orderBy: { lineNo: 'asc' } },
              employee: {
                select: {
                  code: true,
                  nameAr: true,
                  nationalId: true,
                  jobTitle: true,
                  department: true,
                  hireDate: true,
                  endDate: true,
                  endReason: true,
                  pay: { select: { payMethod: true, bankName: true, iban: true } },
                },
              },
            },
            orderBy: { employee: { code: 'asc' } },
          },
        },
      });
      if (!r) throw new NotFoundException({ code: 'RUN_NOT_FOUND' });
      const provided = await tx.payrollProvision.aggregate({
        where: { runId: id },
        _sum: { amount: true },
      });
      const settings = await tx.payrollSettings.findUnique({
        where: { tenantId: req.auth!.tenantId! },
        select: { eosProvision: true },
      });
      return {
        ...r,
        /** Added to the end of service provision; negative when a settlement released it. */
        provision: provided._sum.amount?.toFixed() ?? '0',
        provisionEnabled: r.kind === 'monthly' && Boolean(settings?.eosProvision),
        month: fmt(r.month).slice(0, 7),
        date: fmt(r.date),
        payments: r.payments.map((p) => ({
          id: p.id,
          date: fmt(p.date),
          accountId: p.accountId,
          amount: p.amount.toFixed(),
          reversed: p.reversalEntryId !== null,
        })),
        slips: r.slips.map((s) => ({
          id: s.id,
          employeeId: s.employeeId,
          employee: {
            ...s.employee,
            hireDate: fmt(s.employee.hireDate),
            endDate: s.employee.endDate ? fmt(s.employee.endDate) : null,
          },
          absenceDays: s.absenceDays.toFixed(),
          overtimeHours: s.overtimeHours.toFixed(),
          nightHours: s.nightHours.toFixed(),
          bonus: s.bonus.toFixed(),
          penalty: s.penalty.toFixed(),
          note: s.note,
          insuranceDue: s.insuranceDue,
          endOfService: s.endOfService?.toFixed() ?? null,
          leaveDays: s.leaveDays?.toFixed() ?? null,
          gross: s.gross.toFixed(),
          deductions: s.deductions.toFixed(),
          net: s.net.toFixed(),
          employerCost: s.employerCost.toFixed(),
          warnings: s.warnings,
          paid: s.paymentId !== null,
          items: s.items.map((i) => ({
            side: i.side,
            kind: i.kind,
            quantity: i.quantity?.toFixed() ?? null,
            amount: i.amount.toFixed(),
          })),
        })),
      };
    });
  }

  /** The same permission as seeing salaries and IBANs, which this holds. */
  @Get('runs/:id/bank-file')
  @RequirePermission('payroll.runs.view')
  async bankFile(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.payroll.bankFile(tx, req.auth!.tenantId!, id));
  }

  @Post('runs')
  @HttpCode(201)
  @RequirePermission('payroll.runs.manage')
  async createRun(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(RunBody)) body: z.infer<typeof RunBody>,
  ) {
    return this.inTenant(req, (tx) =>
      this.payroll.createMonthly(tx, this.ctx(req), {
        branchId: body.branchId,
        month: monthStart(body.month),
        date: body.date ? toDate(body.date) : undefined,
      }),
    );
  }

  @Post('settlements')
  @HttpCode(201)
  @RequirePermission('payroll.runs.manage')
  async createSettlement(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SettlementBody)) body: z.infer<typeof SettlementBody>,
  ) {
    return this.inTenant(req, (tx) =>
      this.payroll.createSettlement(tx, this.ctx(req), {
        employeeId: body.employeeId,
        date: body.date ? toDate(body.date) : undefined,
      }),
    );
  }

  @Patch('runs/:id/slips/:slipId')
  @RequirePermission('payroll.runs.manage')
  async updateSlip(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('slipId', new ParseUUIDPipe()) slipId: string,
    @Body(new ZodPipe(SlipPatch)) body: z.infer<typeof SlipPatch>,
  ) {
    await this.inTenant(req, (tx) => this.payroll.updateSlip(tx, this.ctx(req), id, slipId, body));
    return { id: slipId };
  }

  @Delete('runs/:id/slips/:slipId')
  @HttpCode(204)
  @RequirePermission('payroll.runs.manage')
  async removeSlip(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('slipId', new ParseUUIDPipe()) slipId: string,
  ): Promise<void> {
    await this.inTenant(req, (tx) => this.payroll.removeSlip(tx, this.ctx(req), id, slipId));
  }

  @Post('runs/:id/recalculate')
  @HttpCode(200)
  @RequirePermission('payroll.runs.manage')
  async recalculate(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.inTenant(req, (tx) => this.payroll.recalculate(tx, this.ctx(req), id));
    return { id };
  }

  @Delete('runs/:id')
  @HttpCode(204)
  @RequirePermission('payroll.runs.manage')
  async removeRun(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.inTenant(req, (tx) => this.payroll.removeDraft(tx, this.ctx(req), id));
  }

  @Post('runs/:id/post')
  @HttpCode(200)
  @RequirePermission('payroll.runs.post')
  async post(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.payroll.postOrSubmit(tx, this.ctx(req), id));
  }

  @Post('runs/:id/reverse')
  @HttpCode(200)
  @RequirePermission('payroll.runs.post')
  async reverse(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ReasonBody)) body: z.infer<typeof ReasonBody>,
  ) {
    await this.inTenant(req, (tx) => this.payroll.reverse(tx, this.ctx(req), id, body.reason));
    return { id };
  }

  @Post('runs/:id/payments')
  @HttpCode(201)
  @RequirePermission('payroll.runs.post')
  async pay(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(PaymentBody)) body: z.infer<typeof PaymentBody>,
  ) {
    return this.inTenant(req, (tx) =>
      this.payroll.pay(tx, this.ctx(req), id, { ...body, date: toDate(body.date) }),
    );
  }

  @Post('payments/:id/reverse')
  @HttpCode(200)
  @RequirePermission('payroll.runs.post')
  async reversePayment(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ReasonBody)) body: z.infer<typeof ReasonBody>,
  ) {
    await this.inTenant(req, (tx) =>
      this.payroll.reversePayment(tx, this.ctx(req), id, body.reason),
    );
    return { id };
  }
}
