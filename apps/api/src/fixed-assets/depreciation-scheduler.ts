import {
  HttpException,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { captureException } from '@sentry/nestjs';
import { fmt, toDate } from '../accounting/dates.js';
import { effectiveStatus, isWritable } from '../billing/subscription-status.js';
import { writeAudit } from '../common/audit.js';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { enqueue } from '../jobs/queue.js';
import { JobWorker } from '../jobs/worker.service.js';
import { NotifyService } from '../notifications/notify.service.js';
import { FixedAssetsService, monthStart, type Ctx } from './fixed-assets.service.js';

export const DEPRECIATION_QUEUE = 'fixed_assets.depreciation';
const SWEEP_MS = 60 * 60 * 1000;
/** Far more months than any asset has waited; stops a loop that makes no progress. */
const MAX_MONTHS = 1200;

/**
 * Posts depreciation by itself after each month ends, for companies that switched it on.
 * Swept at start-up and every hour, so a server that was asleep on the first catches up.
 */
@Injectable()
export class DepreciationScheduler
  implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy
{
  private readonly log = new Logger('DepreciationScheduler');
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly assets: FixedAssetsService,
    private readonly worker: JobWorker,
    private readonly notify: NotifyService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit(): void {
    this.worker.register(DEPRECIATION_QUEUE, async (job) => {
      if (job.tenant_id) await this.runDue(job.tenant_id, new Date());
    });
  }

  onApplicationBootstrap(): void {
    if (this.env.NODE_ENV === 'test' || this.env.JOBS_WORKER === 'off') return;
    const sweep = () =>
      void this.sweep().catch((err: Error) => {
        captureException(err);
        this.log.error(`Depreciation sweep failed: ${err.message}`);
      });
    sweep();
    this.timer = setInterval(sweep, SWEEP_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Queues a job for every company with a month to look at. Returns how many. */
  async sweep(): Promise<number> {
    const rows = await this.prisma.client.$queryRaw<{ n: number }[]>`
      SELECT depreciation_sweep() AS n`;
    return rows[0]!.n;
  }

  async view(tx: TenantTx, ctx: Ctx) {
    const s = await tx.depreciationSchedule.findUnique({ where: { tenantId: ctx.tenantId } });
    return {
      enabled: s?.enabled ?? false,
      lastMonth: s?.lastMonth ? fmt(s.lastMonth).slice(0, 7) : null,
      lastRunAt: s?.lastRunAt ?? null,
      lastError: s?.lastError ?? null,
    };
  }

  async set(tx: TenantTx, ctx: Ctx, enabled: boolean) {
    const old = await tx.depreciationSchedule.findUnique({ where: { tenantId: ctx.tenantId } });
    if ((old?.enabled ?? false) !== enabled) {
      // Switching on looks at every finished month again.
      const data = { enabled, enabledBy: ctx.userId, lastError: null, lastMonth: null };
      await tx.depreciationSchedule.upsert({
        where: { tenantId: ctx.tenantId },
        create: { tenantId: ctx.tenantId, ...data },
        update: enabled ? data : { enabled, lastError: null },
      });
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorId: ctx.userId,
        action: 'fixed_assets.depreciation_schedule',
        entity: 'depreciation_schedule',
        entityId: ctx.tenantId,
        after: { enabled },
      });
      if (enabled) await enqueue(tx, DEPRECIATION_QUEUE, {});
    }
    return this.view(tx, ctx);
  }

  /** Posts every finished month still due, oldest first, each in its own transaction. */
  async runDue(tenantId: string, now: Date): Promise<void> {
    const posted: string[] = [];
    let failure: string | null = null;
    let finished = false;
    for (let i = 0; i < MAX_MONTHS && !finished; i++) {
      const plan = await this.prisma.forTenant(tenantId, (tx) => this.plan(tx, tenantId, now));
      if (!plan) break;
      const ctx = { tenantId, userId: plan.userId };
      try {
        const month = await this.prisma.forContext(
          ctx,
          async (tx) => {
            const due = await this.assets.oldestDue(tx);
            if (!due || due > plan.target) return null;
            await this.assets.depreciate(tx, ctx, due, true);
            return fmt(due).slice(0, 7);
          },
          { timeout: 60_000 },
        );
        if (month) posted.push(month);
        else finished = true;
      } catch (err) {
        // A rule said no (closed period, missing year ...): people must act, retrying will not help.
        if (!(err instanceof HttpException)) throw err;
        const code = (err.getResponse() as { code?: string }).code ?? 'ERROR';
        // Someone ran the month by hand meanwhile.
        if (code === 'NOTHING_TO_DEPRECIATE') continue;
        failure = code;
        break;
      }
    }
    if (posted.length || failure || finished) {
      await this.record(tenantId, now, { posted, failure, finished });
    }
  }

  /** Whether the company still wants it, may write, and has a finished month not looked at. */
  private async plan(tx: TenantTx, tenantId: string, now: Date) {
    const s = await tx.depreciationSchedule.findUnique({ where: { tenantId } });
    if (!s?.enabled) return null;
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
    const on = await tx.tenantModule.count({ where: { moduleKey: 'fixed_assets' } });
    if (!on || !sub || !isWritable(effectiveStatus(sub))) return null;
    const target = await this.target(tx, tenantId, now);
    return s.lastMonth && s.lastMonth >= target ? null : { target, userId: s.enabledBy };
  }

  /** The last month that has ended by the company's own clock. */
  private async target(tx: TenantTx, tenantId: string, now: Date): Promise<Date> {
    const { timezone } = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { timezone: true },
    });
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(now);
    return monthStart(toDate(day), -1);
  }

  private async record(
    tenantId: string,
    now: Date,
    r: { posted: string[]; failure: string | null; finished: boolean },
  ): Promise<void> {
    await this.prisma.forTenant(tenantId, async (tx) => {
      const old = await tx.depreciationSchedule.findUniqueOrThrow({ where: { tenantId } });
      await tx.depreciationSchedule.update({
        where: { tenantId },
        data: {
          lastRunAt: now,
          lastError: r.failure,
          ...(r.finished ? { lastMonth: await this.target(tx, tenantId, now) } : {}),
        },
        select: { tenantId: true },
      });
      const owners = await this.notify.owners(tx, tenantId);
      // Whoever switched it on hears too, unless they have left the company.
      const by = await tx.membership.count({
        where: { tenantId, userId: old.enabledBy, status: 'active' },
      });
      const users = by ? [...owners, old.enabledBy] : owners;
      if (r.posted.length) {
        const months = r.posted.join('، ');
        await this.notify.notify(tx, tenantId, users, {
          kind: 'fixed_assets.depreciation_posted',
          titleAr: 'رُحّل إهلاك الأصول تلقائيًا',
          titleEn: 'Depreciation was posted automatically',
          bodyAr: `الأشهر: ${months}`,
          bodyEn: `Months: ${r.posted.join(', ')}`,
          link: '/assets/depreciation',
        });
      }
      // It is tried again every day; say so once, not daily.
      if (r.failure && r.failure !== old.lastError) {
        await this.notify.notify(tx, tenantId, users, {
          kind: 'fixed_assets.depreciation_failed',
          titleAr: 'توقف الإهلاك التلقائي',
          titleEn: 'Automatic depreciation stopped',
          bodyAr: 'لم يُرحَّل إهلاك شهر مستحق. افتح شاشة الإهلاك لمعرفة السبب.',
          bodyEn: 'A month that is due was not posted. Open the depreciation screen to see why.',
          link: '/assets/depreciation',
          email: true,
        });
      }
    });
  }
}
