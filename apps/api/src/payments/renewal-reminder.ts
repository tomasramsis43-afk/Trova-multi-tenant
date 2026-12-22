import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { captureException } from '@sentry/nestjs';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { JobWorker } from '../jobs/worker.service.js';
import { NotifyService } from '../notifications/notify.service.js';
import { paymobAccount, REGIONS } from './paymob.js';
import { PaymentsService } from './payments.service.js';

export const RENEWAL_QUEUE = 'billing.renewal_reminder';
export const CHECK_QUEUE = 'billing.payment_check';
const SWEEP_MS = 60 * 60 * 1000;

/**
 * The hourly billing jobs, only where Paymob is set up: asks about payments whose callback
 * never came, and tells the owners a week before the paid period ends, once per period.
 */
@Injectable()
export class RenewalReminder implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('RenewalReminder');
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly worker: JobWorker,
    private readonly notifier: NotifyService,
    private readonly payments: PaymentsService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit(): void {
    this.worker.register(RENEWAL_QUEUE, async (job) => {
      if (job.tenant_id) await this.remind(job.tenant_id);
    });
    this.worker.register(CHECK_QUEUE, async (job) => {
      const { orderId, userId } = job.payload as { orderId: string; userId: string };
      if (job.tenant_id) await this.payments.check({ tenantId: job.tenant_id, userId }, orderId);
    });
  }

  onApplicationBootstrap(): void {
    if (this.env.NODE_ENV === 'test' || this.env.JOBS_WORKER === 'off') return;
    if (!REGIONS.some((r) => paymobAccount(this.env, r))) return;
    const sweep = () =>
      void Promise.all([this.sweep(), this.sweepChecks()]).catch((err: Error) => {
        captureException(err);
        this.log.error(`Billing sweep failed: ${err.message}`);
      });
    sweep();
    this.timer = setInterval(sweep, SWEEP_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Queues a job for every company whose period ends within a week. Returns how many. */
  async sweep(): Promise<number> {
    const rows = await this.prisma.client.$queryRaw<{ n: number }[]>`
      SELECT renewal_reminder_sweep() AS n`;
    return rows[0]!.n;
  }

  /** Queues a status check for every recent payment that is still open. */
  async sweepChecks(): Promise<number> {
    const rows = await this.prisma.client.$queryRaw<{ n: number }[]>`
      SELECT payment_check_sweep() AS n`;
    return rows[0]!.n;
  }

  async remind(tenantId: string): Promise<void> {
    await this.prisma.forTenant(tenantId, async (tx) => {
      await this.notifier.notify(tx, tenantId, await this.notifier.owners(tx, tenantId), {
        kind: 'subscription.renewal_due',
        titleAr: 'اشتراكك ينتهي خلال أيام',
        titleEn: 'Your subscription ends in a few days',
        bodyAr: 'جدّد من صفحة الاشتراك، أو تواصل معنا.',
        bodyEn: 'Renew from the subscription page, or contact us.',
        link: '/settings/subscription',
        email: true,
      });
    });
  }
}
