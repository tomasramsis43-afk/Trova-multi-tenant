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
import { RecurringService } from './recurring.service.js';

export const RECURRING_QUEUE = 'recurring.due';
const SWEEP_MS = 60 * 60 * 1000;

/** Makes the drafts and pending occurrences that have come due. Swept at start-up and hourly. */
@Injectable()
export class RecurringScheduler implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('RecurringScheduler');
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly recurring: RecurringService,
    private readonly worker: JobWorker,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit(): void {
    this.worker.register(RECURRING_QUEUE, async (job) => {
      if (job.tenant_id) await this.recurring.runDue(job.tenant_id);
    });
  }

  onApplicationBootstrap(): void {
    if (this.env.NODE_ENV === 'test' || this.env.JOBS_WORKER === 'off') return;
    const sweep = () =>
      void this.sweep().catch((err: Error) => {
        captureException(err);
        this.log.error(`Recurring sweep failed: ${err.message}`);
      });
    sweep();
    this.timer = setInterval(sweep, SWEEP_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Queues one job a day for each company that may write. Returns how many. */
  async sweep(): Promise<number> {
    const rows = await this.prisma.client.$queryRaw<{ n: number }[]>`
      SELECT recurring_sweep() AS n`;
    return rows[0]!.n;
  }
}
