import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { captureException } from '@sentry/nestjs';
import type { Prisma, TenantTx } from '@trova/db';
import { addMonths, fmt, toDate } from '../accounting/dates.js';
import { checkExpense, createExpenseVoucher } from '../accounting/expense-voucher.js';
import { JournalService } from '../accounting/journal.service.js';
import { AuthzService, type Grants } from '../authz/authz.service.js';
import { COMPANY_SCOPE, inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { effectiveStatus, isWritable } from '../billing/subscription-status.js';
import { writeAudit } from '../common/audit.js';
import { PrismaService } from '../database/prisma.service.js';
import { NotifyService } from '../notifications/notify.service.js';
import { today } from '../projects/projects.service.js';
import { SalesInvoiceService } from '../sales/sales-invoice.service.js';
import { PAYLOADS, type Kind, type Payloads } from './payload.js';
import { dueDate, firstIndex, LAST_DATE, YEARS_BACK, type Frequency } from './schedule.js';

/** The most occurrences one look makes for a template; the rest follow at the next looks. */
export const CATCH_UP_CAP = 3;

interface Ctx {
  tenantId: string;
  userId: string;
}

export interface TemplateInput {
  name: string;
  frequency: Frequency;
  startDate: string;
  endDate?: string | null;
  payload: unknown;
}

/** What it takes to make each kind, the same as making the document by hand. */
export const WRITE_PERMISSIONS: Record<Kind, string[]> = {
  journal: ['accounting.journal.create'],
  expense: ['accounting.journal.post', 'accounting.journal.create'],
  sales_invoice: ['sales.invoices.create'],
};
const MODULE: Record<Kind, string> = {
  journal: 'accounting',
  expense: 'accounting',
  sales_invoice: 'sales',
};

export function requireWrite(kind: Kind, grants: Grants): void {
  // The first one is the route's own permission, which may be held for a branch.
  for (const permission of WRITE_PERMISSIONS[kind].slice(1)) {
    if (!AuthzService.allows(grants, permission)) {
      throw new ForbiddenException({ code: 'PERMISSION_DENIED', permission });
    }
  }
}

function errorCode(e: unknown): string {
  if (e instanceof HttpException) {
    const code = (e.getResponse() as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  captureException(e);
  return 'GENERATION_FAILED';
}

/** Templates and their occurrences. Nothing here posts a journal entry or an invoice. */
@Injectable()
export class RecurringService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly journal: JournalService,
    private readonly invoices: SalesInvoiceService,
    private readonly notify: NotifyService,
  ) {}

  // ---------- definition ----------

  /** Checks a template's lines as the document would be checked, writing nothing. */
  private async check(
    tx: TenantTx,
    tenantId: string,
    scope: BranchScope,
    kind: Kind,
    raw: unknown,
    date: Date,
  ): Promise<{ payload: object; branchId: string; amount: string; party: string | null }> {
    const parsed = PAYLOADS[kind].safeParse(raw);
    if (!parsed.success) {
      throw new BadRequestException({ code: 'RECURRING_TEMPLATE_INVALID' });
    }
    if (kind === 'journal') {
      const p = parsed.data as Payloads['journal'];
      const amount = await this.journal.checkTemplate(tx, tenantId, { ...p, date });
      return { payload: p, branchId: p.branchId, amount, party: p.memo ?? null };
    }
    if (kind === 'expense') {
      const p = parsed.data as Payloads['expense'];
      await checkExpense(tx, tenantId, p);
      return { payload: p, branchId: p.branchId, amount: p.total, party: p.payee };
    }
    const p = parsed.data as Payloads['sales_invoice'];
    const { header } = await this.invoices.build(tx, tenantId, scope, { ...p, date });
    const customer = await tx.customer.findUniqueOrThrow({
      where: { id: p.customerId },
      select: { nameAr: true },
    });
    return { payload: p, branchId: header.branchId, amount: header.total, party: customer.nameAr };
  }

  /** A date is bounded when it is new: an old template keeps its own as the years pass. */
  private async dates(
    tx: TenantTx,
    tenantId: string,
    input: TemplateInput,
    was?: { startDate: Date; endDate: Date | null },
  ) {
    const start = toDate(input.startDate);
    const end = input.endDate ? toDate(input.endDate) : null;
    if (end && end < start) throw new BadRequestException({ code: 'RECURRING_END_BEFORE_START' });
    const newStart = !was || fmt(was.startDate) !== input.startDate;
    const newEnd = !was || (was.endDate && fmt(was.endDate)) !== (input.endDate ?? null);
    const last = toDate(LAST_DATE);
    const first = addMonths(toDate(await today(tx, tenantId)), -12 * YEARS_BACK);
    if ((newStart && (start < first || start > last)) || (newEnd && end && end > last)) {
      throw new BadRequestException({ code: 'RECURRING_DATE_OUT_OF_RANGE' });
    }
    return { start, end };
  }

  /** The date of index `k`, or nothing once the template has ended. */
  private due(start: Date, end: Date | null, frequency: Frequency, k: number): Date | null {
    const d = toDate(dueDate(fmt(start), frequency, k));
    return end && d > end ? null : d;
  }

  async create(tx: TenantTx, ctx: Ctx, scope: BranchScope, kind: Kind, input: TemplateInput) {
    const { start, end } = await this.dates(tx, ctx.tenantId, input);
    const c = await this.check(tx, ctx.tenantId, scope, kind, input.payload, start);
    const row = await tx.recurringTemplate.create({
      data: {
        tenantId: ctx.tenantId,
        kind,
        name: input.name,
        frequency: input.frequency,
        startDate: start,
        endDate: end,
        nextDue: start,
        branchId: c.branchId,
        payload: c.payload as Prisma.InputJsonValue,
        amount: c.amount,
        party: c.party,
        ownerId: ctx.userId,
      },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'recurring.create', row.id, { kind, name: input.name });
    return row;
  }

  /** Whoever saves a template takes it over: it is generated with their permissions. */
  async replace(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    kind: Kind,
    id: string,
    input: TemplateInput,
  ): Promise<void> {
    const was = await this.locked(tx, scope, kind, id);
    const { start, end } = await this.dates(tx, ctx.tenantId, input, was);
    const c = await this.check(tx, ctx.tenantId, scope, kind, input.payload, start);
    let nextIndex = was.nextIndex;
    if (fmt(was.startDate) !== input.startDate || was.frequency !== input.frequency) {
      // A new calendar starts after whatever was already handled, and after any pause.
      const last = await tx.recurringOccurrence.findFirst({
        where: { templateId: id },
        select: { dueDate: true },
        orderBy: { dueDate: 'desc' },
      });
      const after = last ? fmt(last.dueDate) : '';
      const resumed = was.resumedFrom ? fmt(was.resumedFrom) : '';
      nextIndex = firstIndex(input.startDate, input.frequency, (d) => d > after && d >= resumed);
    }
    await tx.recurringTemplate.update({
      where: { id },
      data: {
        name: input.name,
        frequency: input.frequency,
        startDate: start,
        endDate: end,
        nextIndex,
        nextDue: this.due(start, end, input.frequency, nextIndex),
        branchId: c.branchId,
        payload: c.payload as Prisma.InputJsonValue,
        amount: c.amount,
        party: c.party,
        ownerId: ctx.userId,
        version: { increment: 1 },
        lastError: null,
        lastErrorAt: null,
      },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'recurring.update', id, { kind, name: input.name });
  }

  async remove(tx: TenantTx, ctx: Ctx, scope: BranchScope, kind: Kind, id: string) {
    const t = await this.locked(tx, scope, kind, id);
    // A voucher waiting for confirmation would vanish with its template.
    if (await tx.recurringOccurrence.count({ where: { templateId: id, status: 'pending' } })) {
      throw new ConflictException({ code: 'RECURRING_HAS_PENDING' });
    }
    await tx.recurringTemplate.delete({ where: { id }, select: { id: true } });
    await this.audit(tx, ctx, 'recurring.delete', id, { kind, name: t.name });
  }

  /** Dates that pass while a template is paused are not made up when it resumes. */
  async setPaused(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    kind: Kind,
    id: string,
    paused: boolean,
  ): Promise<void> {
    const t = await this.locked(tx, scope, kind, id);
    if (t.paused === paused) return;
    let data: Prisma.RecurringTemplateUpdateInput = { paused };
    if (!paused) {
      const now = await today(tx, ctx.tenantId);
      const frequency = t.frequency as Frequency;
      const nextIndex = firstIndex(fmt(t.startDate), frequency, (d) => d >= now, t.nextIndex);
      data = {
        paused,
        resumedFrom: toDate(now),
        nextIndex,
        nextDue: this.due(t.startDate, t.endDate, frequency, nextIndex),
      };
    }
    await tx.recurringTemplate.update({ where: { id }, data, select: { id: true } });
    await this.audit(tx, ctx, paused ? 'recurring.pause' : 'recurring.resume', id, { kind });
  }

  /** The template, locked, so that one due date is never handled twice. */
  private async locked(tx: TenantTx, scope: BranchScope, kind: Kind, id: string) {
    await tx.$executeRaw`SELECT 1 FROM recurring_templates WHERE id = ${id}::uuid FOR UPDATE`;
    const t = await tx.recurringTemplate.findUnique({ where: { id } });
    if (!t || t.kind !== kind || !inBranchScope(scope, t.branchId)) {
      throw new NotFoundException({ code: 'RECURRING_NOT_FOUND' });
    }
    return t;
  }

  // ---------- occurrences ----------

  /** Makes the draft (or the pending occurrence) for the next date and moves on. */
  private async occur(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    t: Awaited<ReturnType<RecurringService['locked']>>,
    skip = false,
  ): Promise<{ id: string; docId: string | null }> {
    const kind = t.kind as Kind;
    const date = t.nextDue!;
    let docId: string | null = null;
    let made: Prisma.RecurringTemplateUpdateInput = {};
    if (!skip) {
      const c = await this.check(tx, ctx.tenantId, scope, kind, t.payload, date);
      if (kind === 'journal') {
        const p = c.payload as Payloads['journal'];
        docId = (await this.journal.createDraft(tx, ctx, { ...p, date })).id;
      } else if (kind === 'sales_invoice') {
        const p = c.payload as Payloads['sales_invoice'];
        docId = (await this.invoices.createDraft(tx, ctx, scope, { ...p, date })).id;
      }
      made = { amount: c.amount, party: c.party, lastError: null, lastErrorAt: null };
    }
    const status = skip ? 'skipped' : kind === 'expense' ? 'pending' : 'created';
    const row = await tx.recurringOccurrence.create({
      data: { tenantId: ctx.tenantId, templateId: t.id, dueDate: date, status, docId },
      select: { id: true },
    });
    t.nextIndex += 1;
    t.nextDue = this.due(t.startDate, t.endDate, t.frequency as Frequency, t.nextIndex);
    await tx.recurringTemplate.update({
      where: { id: t.id },
      data: {
        nextIndex: t.nextIndex,
        nextDue: t.nextDue,
        ...made,
      },
      select: { id: true },
    });
    return { id: row.id, docId };
  }

  /**
   * "Generate now" and "skip", for the date the caller was looking at: a second press finds it
   * handled instead of taking the one after.
   */
  async handleNext(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    kind: Kind,
    id: string,
    due: string,
    skip: boolean,
  ) {
    const t = await this.locked(tx, scope, kind, id);
    if (!t.nextDue || fmt(t.nextDue) !== due) {
      throw new ConflictException({ code: 'OCCURRENCE_ALREADY_HANDLED' });
    }
    const made = await this.occur(tx, ctx, scope, t, skip);
    await this.audit(tx, ctx, skip ? 'recurring.skip' : 'recurring.generate', id, { due });
    return { occurrenceId: made.id, docId: made.docId };
  }

  private async pendingExpense(tx: TenantTx, id: string, occurrenceId: string) {
    // The template first, as everywhere, so two requests queue instead of crossing.
    const t = await this.locked(tx, COMPANY_SCOPE, 'expense', id);
    const o = await tx.recurringOccurrence.findFirst({
      where: { id: occurrenceId, templateId: id },
    });
    if (!o) throw new NotFoundException({ code: 'RECURRING_NOT_FOUND' });
    return { t, o };
  }

  /** The reviewed voucher goes the normal way: its permissions, approvals and period checks. */
  async confirmExpense(
    tx: TenantTx,
    ctx: Ctx,
    grants: Grants,
    id: string,
    occurrenceId: string,
    date: string | undefined,
    version: number,
  ) {
    requireWrite('expense', grants);
    const { t, o } = await this.pendingExpense(tx, id, occurrenceId);
    if (o.status !== 'pending') {
      throw new ConflictException({ code: 'OCCURRENCE_ALREADY_HANDLED' });
    }
    // Saved again since the screen was read: what was confirmed is not what would be posted.
    if (t.version !== version) {
      throw new ConflictException({ code: 'RECURRING_TEMPLATE_CHANGED' });
    }
    const parsed = PAYLOADS.expense.safeParse(t.payload);
    if (!parsed.success) throw new ConflictException({ code: 'RECURRING_TEMPLATE_INVALID' });
    const voucher = await createExpenseVoucher(tx, this.journal, ctx, grants, {
      ...parsed.data,
      requestId: o.id,
      date: date ?? fmt(o.dueDate),
    });
    await tx.recurringOccurrence.update({
      where: { id: o.id },
      data: { status: 'created', docId: voucher.entryId },
      select: { id: true },
    });
    return voucher;
  }

  async skipExpense(tx: TenantTx, ctx: Ctx, id: string, occurrenceId: string): Promise<void> {
    const { o } = await this.pendingExpense(tx, id, occurrenceId);
    if (o.status !== 'pending') {
      throw new ConflictException({ code: 'OCCURRENCE_ALREADY_HANDLED' });
    }
    await tx.recurringOccurrence.update({
      where: { id: o.id },
      data: { status: 'skipped' },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'recurring.skip', id, { due: fmt(o.dueDate) });
  }

  // ---------- scheduler ----------

  /**
   * Handles what has come due, each template in its own transaction and with the permissions its
   * owner holds now. A failure is kept on the template, which stays on the same date.
   */
  async runDue(tenantId: string): Promise<void> {
    const due = await this.prisma.forTenant(tenantId, async (tx) => {
      const sub = await tx.subscription.findUnique({
        where: { tenantId },
        select: {
          status: true,
          trialEndsAt: true,
          currentPeriodEnd: true,
          suspendedAt: true,
          cancelledAt: true,
        },
      });
      if (!sub || !isWritable(effectiveStatus(sub))) return null;
      const modules = (await tx.tenantModule.findMany({ select: { moduleKey: true } })).map(
        (m) => m.moduleKey,
      );
      const day = await today(tx, tenantId);
      const rows = await tx.recurringTemplate.findMany({
        where: { paused: false, nextDue: { lte: toDate(day) } },
        select: { id: true, kind: true, ownerId: true },
        orderBy: { nextDue: 'asc' },
      });
      return { day, rows: rows.filter((r) => modules.includes(MODULE[r.kind as Kind])) };
    });
    if (!due) return;
    for (const { id, kind, ownerId } of due.rows) {
      const ctx = { tenantId, userId: ownerId };
      try {
        await this.prisma.forContext(
          ctx,
          (tx) => this.catchUp(tx, ctx, kind as Kind, id, due.day),
          { timeout: 60_000 },
        );
      } catch (e) {
        await this.failed(ctx, id, errorCode(e));
      }
    }
  }

  private async ownerScope(tx: TenantTx, ctx: Ctx, kind: Kind): Promise<BranchScope> {
    const grants = await new AuthzService().grants(tx, ctx.tenantId, ctx.userId);
    const [route, ...rest] = WRITE_PERMISSIONS[kind];
    const denied = new ForbiddenException({ code: 'RECURRING_OWNER_NOT_ALLOWED' });
    if (!grants || rest.some((p) => !AuthzService.allows(grants, p))) throw denied;
    if (AuthzService.allows(grants, route!)) return COMPANY_SCOPE;
    // Only sales routes are open to a branch holder, as when the invoice is made by hand.
    const ids = kind === 'sales_invoice' ? grants.byBranch.get(route!) : undefined;
    if (!ids?.size) throw denied;
    return { kind: 'branches', ids };
  }

  private async catchUp(tx: TenantTx, ctx: Ctx, kind: Kind, id: string, day: string) {
    const t = await this.locked(tx, COMPANY_SCOPE, kind, id);
    const waiting = () => !t.paused && t.nextDue !== null && fmt(t.nextDue) <= day;
    // Another server may have been here first, or the owner changed.
    if (!waiting() || t.ownerId !== ctx.userId) return;
    const scope = await this.ownerScope(tx, ctx, kind);
    if (!inBranchScope(scope, t.branchId)) {
      throw new ForbiddenException({ code: 'RECURRING_OWNER_NOT_ALLOWED' });
    }
    let made = 0;
    while (made < CATCH_UP_CAP && waiting()) {
      await this.occur(tx, ctx, scope, t);
      made += 1;
    }
    await this.notify.notify(tx, ctx.tenantId, [ctx.userId], {
      kind: 'recurring.due',
      titleAr: `مستند متكرر جاهز للمراجعة: ${t.name}`,
      titleEn: `Recurring document ready to review: ${t.name}`,
      bodyAr:
        kind === 'expense'
          ? `سندات مستحقة تنتظر تأكيدك: ${made}. لم يُصرف شيء بعد.`
          : `مسودات جديدة: ${made}. لم يُرحّل شيء.`,
      bodyEn:
        kind === 'expense'
          ? `Due vouchers waiting for you to confirm: ${made}. Nothing has been paid yet.`
          : `New drafts: ${made}. Nothing has been posted.`,
      link: '/accounting/recurring',
    });
  }

  private async failed(ctx: Ctx, id: string, code: string): Promise<void> {
    await this.prisma.forContext(ctx, async (tx) => {
      const t = await tx.recurringTemplate.findUnique({
        where: { id },
        select: { name: true, lastError: true },
      });
      if (!t) return;
      await tx.recurringTemplate.update({
        where: { id },
        data: { lastError: code, lastErrorAt: new Date() },
        select: { id: true },
      });
      // Told once, not at every look while it stays broken.
      if (t.lastError === code) return;
      // An owner who lost the permission may not act on it: the company's owners can.
      const owners =
        code === 'RECURRING_OWNER_NOT_ALLOWED' ? await this.notify.owners(tx, ctx.tenantId) : [];
      await this.notify.notify(tx, ctx.tenantId, [ctx.userId, ...owners], {
        kind: 'recurring.failed',
        titleAr: `تعذّر إنشاء المستند المتكرر: ${t.name}`,
        titleEn: `Could not create the recurring document: ${t.name}`,
        bodyAr: 'افتح القالب لمعرفة السبب وتصحيحه.',
        bodyEn: 'Open the template to see why and fix it.',
        link: '/accounting/recurring',
      });
    });
  }

  private audit(tx: TenantTx, ctx: Ctx, action: string, id: string, after: Prisma.InputJsonValue) {
    return writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action,
      entity: 'recurring_template',
      entityId: id,
      after,
    });
  }
}
