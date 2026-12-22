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
import { addDays, toDate } from '../accounting/dates.js';
import { effectiveStatus, isWritable } from '../billing/subscription-status.js';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { JobWorker } from '../jobs/worker.service.js';
import { today } from '../projects/projects.service.js';
import { lockPlan, PlansService } from './plans.service.js';

export const MAINT_PLANS_QUEUE = 'maintenance.plans';
const SWEEP_MS = 60 * 60 * 1000;

/** Raises the preventive orders that have come due. Swept at start-up and every hour. */
@Injectable()
export class MaintenanceScheduler implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('MaintenanceScheduler');
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly plans: PlansService,
    private readonly worker: JobWorker,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit(): void {
    this.worker.register(MAINT_PLANS_QUEUE, async (job) => {
      if (job.tenant_id) await this.runDue(job.tenant_id);
    });
  }

  onApplicationBootstrap(): void {
    if (this.env.NODE_ENV === 'test' || this.env.JOBS_WORKER === 'off') return;
    const sweep = () =>
      void this.sweep().catch((err: Error) => {
        captureException(err);
        this.log.error(`Maintenance sweep failed: ${err.message}`);
      });
    sweep();
    this.timer = setInterval(sweep, SWEEP_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Queues a job for every company with a plan coming due. Returns how many. */
  async sweep(): Promise<number> {
    const rows = await this.prisma.client.$queryRaw<{ n: number }[]>`
      SELECT maintenance_sweep() AS n`;
    return rows[0]!.n;
  }

  /** Each plan in its own transaction: a failure keeps the orders already raised. */
  async runDue(tenantId: string): Promise<void> {
    const due = await this.prisma.forTenant(tenantId, (tx) => this.due(tx, tenantId));
    for (const { id, createdBy } of due) {
      await this.prisma.forContext({ tenantId, userId: createdBy }, async (tx) => {
        await this.plans.createDue(tx, tenantId, await lockPlan(tx, id));
      });
    }
  }

  /** The plans to look at, none when the company has the app off or may not write. */
  private async due(tx: TenantTx, tenantId: string) {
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
    const on = await tx.tenantModule.count({ where: { moduleKey: 'maintenance' } });
    if (!on || !sub || !isWritable(effectiveStatus(sub))) return [];
    const day = toDate(await today(tx, tenantId));
    const plans = await tx.maintPlan.findMany({
      // The longest notice a plan can ask for.
      where: { isActive: true, nextDue: { lte: addDays(day, 90) } },
      select: { id: true, createdBy: true, nextDue: true, leadDays: true },
      orderBy: { nextDue: 'asc' },
    });
    return plans.filter((p) => addDays(p.nextDue, -p.leadDays) <= day);
  }
}
