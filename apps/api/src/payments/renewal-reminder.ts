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

export const RENEWAL_QUEUE = 'billing.renewal_reminder';
const SWEEP_MS = 60 * 60 * 1000;

/** Tells the owners a week before the paid period ends, once per period. */
@Injectable()
export class RenewalReminder implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('RenewalReminder');
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly worker: JobWorker,
    private readonly notifier: NotifyService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit(): void {
    this.worker.register(RENEWAL_QUEUE, async (job) => {
      if (job.tenant_id) await this.remind(job.tenant_id);
    });
  }

  onApplicationBootstrap(): void {
    if (this.env.NODE_ENV === 'test' || this.env.JOBS_WORKER === 'off') return;
    const sweep = () =>
      void this.sweep().catch((err: Error) => {
        captureException(err);
        this.log.error(`Renewal sweep failed: ${err.message}`);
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
