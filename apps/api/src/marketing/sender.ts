import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { captureException } from '@sentry/nestjs';
import type { TenantTx } from '@trova/db';
import { effectiveStatus, isWritable } from '../billing/subscription-status.js';
import { hashToken, newToken } from '../common/tokens.js';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { enqueue } from '../jobs/queue.js';
import { JobWorker } from '../jobs/worker.service.js';
import { MailError, Mailer } from '../mail/mailer.js';
import { fill } from './addresses.js';
import { CampaignsService, MKT_SEND_QUEUE } from './campaigns.service.js';
import { companyName, type Audience } from './common.js';

/** Small enough to finish inside the job's lease even when the provider is slow. */
const BATCH = 20;
/** A trial company is a stranger still: it gets this much of the sender at most. */
export const TRIAL_PER_DAY = 20;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

export function footer(company: string, link: string): string {
  return `\n\n——\nوصلتك هذه الرسالة من ${company}.\nلإيقاف الرسائل: ${link}`;
}

/** The unsubscribe link written into one message. */
export async function issueLink(
  tx: TenantTx,
  recipientId: string,
  origin: string,
): Promise<string> {
  const token = newToken();
  await tx.mktRecipient.update({
    where: { id: recipientId },
    data: { tokenHash: hashToken(token) },
  });
  return `${origin}/u/${token}`;
}

/** Sends email campaigns in the background, a batch at a time, within the daily limit. */
@Injectable()
export class CampaignSender implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly campaigns: CampaignsService,
    private readonly worker: JobWorker,
    private readonly mailer: Mailer,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit(): void {
    this.worker.register(MKT_SEND_QUEUE, async (job) => {
      const { campaignId } = job.payload as { campaignId: string };
      if (job.tenant_id) await this.run(job.tenant_id, campaignId);
    });
  }

  /** How many more emails the company may send today (UTC). */
  async allowance(tx: TenantTx, tenantId: string): Promise<{ limit: number; left: number }> {
    const sub = await tx.subscription.findUnique({ where: { tenantId }, select: { status: true } });
    const all = this.env.MARKETING_EMAILS_PER_DAY;
    const limit = sub?.status === 'active' ? all : Math.min(all, TRIAL_PER_DAY);
    const since = new Date(Math.floor(Date.now() / DAY) * DAY);
    const used = await tx.mktRecipient.count({
      where: { sentAt: { gte: since }, campaign: { channel: 'email' } },
    });
    return { limit, left: Math.max(0, limit - used) };
  }

  async run(tenantId: string, campaignId: string): Promise<void> {
    const batch = await this.prisma.forTenant(tenantId, (tx) =>
      this.prepare(tx, tenantId, campaignId),
    );
    if (!batch) return;

    let throttled = false;
    for (const r of batch.recipients) {
      // Read again each time: someone may have opted out or stopped the campaign meanwhile.
      const link = await this.prisma.forTenant(tenantId, async (tx) => {
        const c = await tx.mktCampaign.findUnique({ where: { id: campaignId } });
        if (c?.status !== 'sending') return null;
        const out = await tx.mktOptout.count({ where: { channel: 'email', address: r.address } });
        if (out) {
          await tx.mktRecipient.update({ where: { id: r.id }, data: { status: 'skipped' } });
          return '';
        }
        return issueLink(tx, r.id, this.env.WEB_ORIGIN);
      });
      if (link === null) return;
      if (!link) continue;

      let error: string | null = null;
      try {
        await this.mailer.send({
          to: r.address,
          subject: fill(batch.subject, r.name, batch.company),
          text: fill(batch.body, r.name, batch.company) + footer(batch.company, link),
          fromName: batch.company,
          ...(batch.replyTo ? { replyTo: batch.replyTo } : {}),
          headers: { 'List-Unsubscribe': `<${link}>` },
        });
      } catch (err) {
        // The provider's own quota: leave the rest pending and try later.
        if (err instanceof MailError && err.status === 429) {
          throttled = true;
          break;
        }
        if (!(err instanceof MailError)) captureException(err);
        error = (err as Error).message.slice(0, 200);
      }
      await this.prisma.forTenant(tenantId, (tx) =>
        tx.mktRecipient.update({
          where: { id: r.id },
          data: error ? { status: 'failed', error } : { status: 'sent', sentAt: new Date() },
        }),
      );
    }

    await this.prisma.forTenant(tenantId, async (tx) => {
      const c = await tx.mktCampaign.findUnique({ where: { id: campaignId } });
      if (c?.status !== 'sending' || (await this.campaigns.finishIfDone(tx, campaignId))) return;
      const left = await tx.mktRecipient.count({ where: { campaignId, status: 'pending' } });
      await this.again(tx, campaignId, throttled ? HOUR : 0, `${left}`);
    });
  }

  private again(tx: TenantTx, campaignId: string, delayMs: number, progress: string) {
    const runAt = new Date(Date.now() + delayMs);
    // A retry of the same step queues nothing; a later hour or day is a new step.
    const bucket = Math.floor(runAt.getTime() / HOUR);
    return enqueue(
      tx,
      MKT_SEND_QUEUE,
      { campaignId },
      {
        runAt,
        dedupeKey: `mkt:${campaignId}:${progress}:${bucket}`,
      },
    );
  }

  private async prepare(tx: TenantTx, tenantId: string, campaignId: string) {
    let c = await tx.mktCampaign.findUnique({ where: { id: campaignId } });
    if (!c || (c.status !== 'sending' && c.status !== 'scheduled')) return null;
    c = await this.campaigns.lock(tx, campaignId);
    if (
      c.status === 'scheduled' &&
      c.scheduledAt &&
      c.scheduledAt.getTime() > Date.now() + 60_000
    ) {
      return null; // Rescheduled: its own job will come.
    }

    const sub = await tx.subscription.findUnique({ where: { tenantId } });
    const modules = new Set(
      (await tx.tenantModule.findMany({ select: { moduleKey: true } })).map((m) => m.moduleKey),
    );
    const stop = () =>
      tx.mktCampaign.update({
        where: { id: campaignId },
        data: { status: 'cancelled', finishedAt: new Date() },
      });
    if (!sub || !isWritable(effectiveStatus(sub)) || !modules.has('marketing')) {
      await stop();
      return null;
    }

    if (c.status === 'scheduled') {
      const audience = c.audience as Audience;
      const needed = audience.source === 'customers' ? 'sales' : 'crm';
      const { contacts } = modules.has(needed)
        ? await this.campaigns.resolveAudience(tx, tenantId, c.channel, audience, modules)
        : { contacts: [] };
      if (contacts.length === 0 || contacts.length > 2_000) {
        await stop();
        return null;
      }
      await this.campaigns.materialize(tx, tenantId, campaignId, c.channel, audience, modules);
    }
    // WhatsApp is sent by hand from the screen.
    if (c.channel !== 'email') return null;

    const { left } = await this.allowance(tx, tenantId);
    if (left === 0) {
      const tomorrow = (Math.floor(Date.now() / DAY) + 1) * DAY + 60_000;
      await this.again(tx, campaignId, tomorrow - Date.now(), 'limit');
      return null;
    }
    const recipients = await tx.mktRecipient.findMany({
      where: { campaignId, status: 'pending' },
      orderBy: { id: 'asc' },
      take: Math.min(BATCH, left),
    });
    if (recipients.length === 0) {
      await this.campaigns.finishIfDone(tx, campaignId);
      return null;
    }
    return {
      recipients,
      subject: c.subject ?? '',
      body: c.body,
      replyTo: c.replyTo,
      company: await companyName(tx, tenantId),
    };
  }
}
