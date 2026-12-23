import { randomUUID } from 'node:crypto';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { captureException } from '@sentry/nestjs';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';

export interface ClaimedJob {
  id: string;
  tenant_id: string | null;
  queue: string;
  payload: unknown;
  attempts: number;
  max_attempts: number;
}

export type JobHandler = (job: ClaimedJob) => Promise<void>;

const LEASE = '5 minutes';
const POLL_MS = 5_000;

/**
 * Runs queued jobs inside the API process. One instance is enough for now; more can run
 * side by side because claiming uses FOR UPDATE SKIP LOCKED.
 */
@Injectable()
export class JobWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('JobWorker');
  private readonly handlers = new Map<string, JobHandler>();
  private readonly workerId = `api-${randomUUID().slice(0, 8)}`;
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  register(queue: string, handler: JobHandler): void {
    this.handlers.set(queue, handler);
  }

  onApplicationBootstrap(): void {
    if (this.env.NODE_ENV === 'test' || this.env.JOBS_WORKER === 'off') return;
    this.timer = setInterval(() => void this.tick(), POLL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while ((await this.runOnce()) > 0) {
        // keep going while there is work
      }
    } catch (err) {
      captureException(err);
      this.log.error(`Job poll failed: ${(err as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  /** Claim and run one batch. Returns how many jobs were taken. */
  async runOnce(limit = 10): Promise<number> {
    const queues = [...this.handlers.keys()];
    if (queues.length === 0) return 0;
    const jobs = await this.prisma.client.$queryRaw<ClaimedJob[]>`
      SELECT * FROM jobs_claim(${this.workerId}, ${queues}::text[], ${limit}, ${LEASE}::interval)`;
    for (const job of jobs) {
      try {
        await this.handlers.get(job.queue)!(job);
        await this.prisma.client.$queryRaw`SELECT jobs_complete(${job.id}::uuid, ${this.workerId})`;
      } catch (err) {
        // Back off: 30s, 2m, 4.5m, 8m ... (attempts squared).
        const retry = `${job.attempts * job.attempts * 30} seconds`;
        const rows = await this.prisma.client.$queryRaw<{ s: string | null }[]>`
          SELECT jobs_fail(${job.id}::uuid, ${this.workerId}, ${(err as Error).message ?? 'error'}, ${retry}::interval) AS s`;
        if (rows[0]?.s === 'dead') {
          captureException(err);
          this.log.error(`Job ${job.id} (${job.queue}) gave up after ${job.attempts} tries`);
        }
      }
    }
    return jobs.length;
  }
}
