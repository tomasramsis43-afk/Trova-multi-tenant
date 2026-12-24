import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { captureException } from '@sentry/nestjs';
import type { TenantTx } from '@trova/db';
import { compare, currencyDecimals, div, mul, roundToCurrency, sub } from '@trova/money';
import { deletionDueAt, effectiveStatus, isWritable } from '../billing/subscription-status.js';
import { ENV, type Env } from '../config/env.js';
import { stockAndLedger } from '../inventory/stock-ledger.js';
import { INVOICE_IS_OPEN } from '../sales/invoice-overview.js';
import { PrismaService } from '../database/prisma.service.js';
import { JobWorker } from '../jobs/worker.service.js';
import { NotifyService, type NoticeInput } from './notify.service.js';

export const REMINDER_QUEUE = 'reminders.daily';
const SWEEP_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const TRIAL_WARNING_DAYS = 3;
const DELETION_WARNING_DAYS = [1, 7, 14, 30];

/**
 * Daily notices: low stock and overdue invoices at most once a week, the end of a trial once,
 * and every day while the stock and the books disagree.
 * Swept at start-up and every hour, so a server that was asleep still looks once that day.
 */
@Injectable()
export class RemindersService implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('Reminders');
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly worker: JobWorker,
    private readonly notifier: NotifyService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit(): void {
    this.worker.register(REMINDER_QUEUE, async (job) => {
      if (job.tenant_id) await this.remind(job.tenant_id, new Date());
    });
  }

  onApplicationBootstrap(): void {
    if (this.env.NODE_ENV === 'test' || this.env.JOBS_WORKER === 'off') return;
    const sweep = () =>
      void this.sweep().catch((err: Error) => {
        captureException(err);
        this.log.error(`Reminder sweep failed: ${err.message}`);
      });
    sweep();
    this.timer = setInterval(sweep, SWEEP_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async sweep(): Promise<number> {
    const rows = await this.prisma.client.$queryRaw<{ n: number }[]>`
      SELECT reminder_sweep() AS n`;
    return rows[0]!.n;
  }

  async remind(tenantId: string, now: Date): Promise<void> {
    await this.prisma.forTenant(tenantId, async (tx) => {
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
      // The stored status lags behind: an ended trial or a lapsed period hears nothing more.
      if (!sub) return;
      if (!isWritable(effectiveStatus(sub, now))) {
        await this.deletionWarning(tx, tenantId, now, deletionDueAt(sub, now));
        return;
      }
      const on = async (moduleKey: string) =>
        (await tx.tenantModule.count({ where: { moduleKey } })) > 0;
      if (await on('inventory')) {
        await this.lowStock(tx, tenantId, now);
        await this.stockMismatch(tx, tenantId, now);
      }
      if (await on('sales')) await this.overdue(tx, tenantId, now);
      await this.trial(tx, tenantId, now, sub);
    });
  }

  private async lowStock(tx: TenantTx, tenantId: string, now: Date): Promise<void> {
    const rows = await tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM (
        SELECT i.id FROM items i
          LEFT JOIN stock_balances b ON b.tenant_id = i.tenant_id AND b.item_id = i.id
         WHERE i.is_active AND i.is_stocked AND i.reorder_level IS NOT NULL
         GROUP BY i.id
        HAVING COALESCE(sum(b.qty), 0) <= i.reorder_level) low`;
    const n = rows[0]!.n;
    if (!n) return;
    await this.once(tx, tenantId, now, 7, 'inventory.stock.view', {
      kind: 'inventory.low_stock',
      titleAr: 'أصناف وصلت حد إعادة الطلب',
      titleEn: 'Items at their reorder level',
      bodyAr: `عدد الأصناف: ${n}`,
      bodyEn: `Items: ${n}`,
      link: '/inventory/stock',
    });
  }

  /**
   * Stock keeps six decimals and entries the currency's, so each move may leave up to half of
   * the smallest coin. A gap wider than that means something is wrong, and is said daily.
   */
  private async stockMismatch(tx: TenantTx, tenantId: string, now: Date): Promise<void> {
    const { total, ledger, moves } = await stockAndLedger(tx);
    const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { baseCurrency: true },
    });
    const half = div('5', String(10 ** (currencyDecimals(baseCurrency) + 1)), 6);
    const gap = compare(total, ledger) > 0 ? sub(total, ledger) : sub(ledger, total);
    if (compare(gap, mul(String(moves), half)) <= 0) return;
    await this.once(tx, tenantId, now, 1, 'inventory.stock.view', {
      kind: 'inventory.ledger_mismatch',
      titleAr: 'قيمة المخزون لا تطابق حساب المخزون',
      titleEn: 'Stock value differs from the inventory account',
      bodyAr: `المخزون: ${roundToCurrency(total, baseCurrency)}، والحساب: ${roundToCurrency(ledger, baseCurrency)}`,
      bodyEn: `Stock: ${roundToCurrency(total, baseCurrency)}, account: ${roundToCurrency(ledger, baseCurrency)}`,
      link: '/inventory/stock',
    });
  }

  private async overdue(tx: TenantTx, tenantId: string, now: Date): Promise<void> {
    const { timezone } = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { timezone: true },
    });
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(now);
    const rows = await tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n
        FROM sales_invoices i
       WHERE i.status = 'posted' AND i.due_date < ${today}::date
         AND ${INVOICE_IS_OPEN}`;
    const n = rows[0]!.n;
    if (!n) return;
    await this.once(tx, tenantId, now, 7, 'sales.receipts.view', {
      kind: 'sales.invoices_overdue',
      titleAr: 'فواتير بيع فات موعد سدادها',
      titleEn: 'Sales invoices past their due date',
      bodyAr: `عدد الفواتير: ${n}`,
      bodyEn: `Invoices: ${n}`,
      link: '/sales/receipts',
    });
  }

  private async trial(
    tx: TenantTx,
    tenantId: string,
    now: Date,
    sub: { status: string; trialEndsAt: Date | null },
  ): Promise<void> {
    const left = sub.trialEndsAt ? sub.trialEndsAt.getTime() - now.getTime() : -1;
    if (sub.status !== 'trialing' || left <= 0 || left > TRIAL_WARNING_DAYS * DAY_MS) return;
    await this.once(tx, tenantId, now, TRIAL_WARNING_DAYS + 1, null, {
      kind: 'subscription.trial_ending',
      titleAr: 'الفترة التجريبية تنتهي خلال أيام',
      titleEn: 'Your trial ends in a few days',
      bodyAr: 'اشترك من صفحة الاشتراك لتستمر في الإضافة والتعديل.',
      bodyEn: 'Subscribe to keep adding and changing records.',
      link: '/settings/subscription',
      email: true,
    });
  }

  /**
   * Before a stopped company's data falls due (docs/SUBSCRIPTIONS.md): once at 30, 14, 7 and 1
   * days. It only tells the owners; nothing here deletes anything.
   */
  private async deletionWarning(
    tx: TenantTx,
    tenantId: string,
    now: Date,
    due: Date | null,
  ): Promise<void> {
    if (!due) return;
    const left = Math.ceil((due.getTime() - now.getTime()) / DAY_MS);
    const step = DELETION_WARNING_DAYS.find((d) => left <= d);
    if (left <= 0 || step === undefined) return;
    const day = due.toISOString().slice(0, 10);
    // The mark names the date and the step, so a later stop is warned about afresh.
    const kind = `deletion:${day}:${step}`;
    const key = { tenantId_kind: { tenantId, kind } };
    if (await tx.reminderMark.findUnique({ where: key, select: { kind: true } })) return;
    await tx.reminderMark.create({ data: { tenantId, kind, sentAt: now } });
    await this.notifier.notify(tx, tenantId, await this.notifier.owners(tx, tenantId), {
      kind: 'subscription.deletion_warning',
      titleAr: `بيانات الشركة تستحق الحذف خلال ${left} يوم`,
      titleEn: `Company data is due for deletion in ${left} days`,
      bodyAr: `تاريخ الاستحقاق ${day}. أعد تفعيل الاشتراك أو صدّر بياناتك قبله.`,
      bodyEn: `Due on ${day}. Reactivate the subscription or export your data before then.`,
      link: '/settings/subscription',
      email: true,
    });
  }

  /** Says it unless the company already heard it within `days`. Owners when no permission. */
  private async once(
    tx: TenantTx,
    tenantId: string,
    now: Date,
    days: number,
    permission: string | null,
    notice: NoticeInput,
  ): Promise<void> {
    const key = { tenantId_kind: { tenantId, kind: notice.kind } };
    const mark = await tx.reminderMark.findUnique({ where: key, select: { sentAt: true } });
    // A few hours of slack, or a run a minute early would wait another whole day.
    if (mark && now.getTime() - mark.sentAt.getTime() < days * DAY_MS - DAY_MS / 4) return;
    await tx.reminderMark.upsert({
      where: key,
      create: { tenantId, kind: notice.kind, sentAt: now },
      update: { sentAt: now },
    });
    const to = permission
      ? await this.notifier.holders(tx, tenantId, permission)
      : await this.notifier.owners(tx, tenantId);
    await this.notifier.notify(tx, tenantId, to, notice);
  }
}
