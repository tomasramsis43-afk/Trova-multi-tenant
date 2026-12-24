import { ConflictException, Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { captureException } from '@sentry/nestjs';
import type { TenantTx } from '@trova/db';
import { AuthzService } from '../authz/authz.service.js';
import { effectiveStatus, isWritable } from '../billing/subscription-status.js';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { enqueue } from '../jobs/queue.js';
import { JobWorker } from '../jobs/worker.service.js';
import { MailError, Mailer } from '../mail/mailer.js';
import { fill } from './addresses.js';
import { CampaignsService, MKT_SEND_QUEUE } from './campaigns.service.js';
import { AUDIENCE_PERMISSION, companyName, type Audience } from './common.js';
import { unsubscribeToken } from './token.js';

/** Small enough to finish inside the job's lease even when the provider is slow. */
const BATCH = 20;
/** A trial company is a stranger still: it gets this much of the sender at most. */
export const TRIAL_PER_DAY = 20;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

export function footer(company: string, link: string): string {
  return `\n\n——\nوصلتك هذه الرسالة من ${company}.\nلإيقاف الرسائل: ${link}`;
}

/** The platform's name stays visible: the message leaves from its address. */
export const senderName = (company: string): string => `${company} عبر Trova`;

export const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** A send that could not finish is someone else's again after this long. */
const CLAIM_MS = 10 * 60 * 1000;
const BACKOFF_MINUTES = [1, 5, 15, 60];
const MAX_STALLS = 8;
/** Stays under the provider's per-second limit and leaves room for sign-up mail. */
const GAP_MS = 600;

interface Item {
  id: string;
  name: string;
  address: string;
}

/** Sends email campaigns in the background, a batch at a time, within the daily limits. */
@Injectable()
export class CampaignSender implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly campaigns: CampaignsService,
    private readonly worker: JobWorker,
    private readonly mailer: Mailer,
    private readonly authz: AuthzService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit(): void {
    this.worker.register(MKT_SEND_QUEUE, async (job) => {
      const { campaignId } = job.payload as { campaignId: string };
      const tenantId = job.tenant_id;
      if (!tenantId) return;
      try {
        await this.run(tenantId, campaignId);
      } catch (err) {
        // The last try: say so on the campaign instead of leaving it "sending" for ever.
        if (job.attempts >= job.max_attempts) {
          await this.prisma.forTenant(tenantId, (tx) => this.pause(tx, campaignId, 'ERROR'));
        }
        throw err;
      }
    });
  }

  link(recipientId: string): string {
    const token = unsubscribeToken(this.env.FIELD_ENCRYPTION_KEY, recipientId);
    return `${this.env.WEB_ORIGIN}/u/${token}`;
  }

  /** How many more emails the company may send today (UTC). */
  async allowance(tx: TenantTx, tenantId: string): Promise<{ limit: number; left: number }> {
    const sub = await tx.subscription.findUnique({ where: { tenantId }, select: { status: true } });
    const all = this.env.MARKETING_EMAILS_PER_DAY;
    const limit = sub?.status === 'active' ? all : Math.min(all, TRIAL_PER_DAY);
    const since = new Date(Math.floor(Date.now() / DAY) * DAY);
    const used = await tx.mktRecipient.count({
      where: { channel: 'email', sentAt: { gte: since } },
    });
    const [platform] = await tx.$queryRaw<{ n: number }[]>`SELECT mkt_sent_today() AS n`;
    const shared = this.env.MARKETING_PLATFORM_PER_DAY - platform!.n;
    return { limit, left: Math.max(0, Math.min(limit - used, shared)) };
  }

  async run(tenantId: string, campaignId: string): Promise<void> {
    const batch = await this.prisma.forTenant(tenantId, (tx) =>
      this.prepare(tx, tenantId, campaignId),
    );
    if (!batch) return;

    let stalled: { seconds?: number } | null = null;
    for (const r of batch.recipients) {
      const claim = await this.prisma.forTenant(tenantId, (tx) => this.claim(tx, campaignId, r));
      if (claim === 'stop') return;
      if (claim === 'skip') continue;

      const link = this.link(r.id);
      let failed: string | null = null;
      try {
        await this.mailer.send({
          to: r.address,
          subject: oneLine(fill(batch.subject, r.name, batch.company)),
          text: fill(batch.body, r.name, batch.company) + footer(batch.company, link),
          fromName: senderName(batch.company),
          ...(batch.replyTo ? { replyTo: batch.replyTo } : {}),
          headers: { 'List-Unsubscribe': `<${link}>` },
          idempotencyKey: `mkt-${r.id}`,
        });
      } catch (err) {
        const status = err instanceof MailError ? err.status : 0;
        // Only these are about this one message.
        if (status === 400 || status === 422) failed = (err as Error).message;
        else {
          await this.prisma.forTenant(tenantId, async (tx) => {
            await tx.mktRecipient.update({ where: { id: r.id }, data: { claimedAt: null } });
            // The sender itself is refused: trying the others would only fail them too.
            if (status === 401 || status === 403) {
              await this.pause(tx, campaignId, 'MAIL_REJECTED');
            }
          });
          if (status === 401 || status === 403) return;
          if (!(err instanceof MailError)) captureException(err);
          const seconds = err instanceof MailError ? err.retryAfterSeconds : undefined;
          stalled = seconds ? { seconds } : {};
          break;
        }
      }
      await this.record(tenantId, r.id, failed);
      if (this.env.NODE_ENV !== 'test') await new Promise((done) => setTimeout(done, GAP_MS));
    }

    await this.prisma.forTenant(tenantId, (tx) => this.next(tx, campaignId, stalled));
  }

  /** The message is gone already, so writing that down is worth a few tries. */
  private async record(tenantId: string, id: string, failed: string | null): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await this.prisma.forTenant(tenantId, (tx) =>
          tx.mktRecipient.update({
            where: { id },
            data: failed
              ? { status: 'failed', error: failed.slice(0, 200) }
              : { status: 'sent', sentAt: new Date() },
          }),
        );
        return;
      } catch (err) {
        if (attempt === 3) throw err;
      }
    }
  }

  /** Read again each time: someone may have opted out or stopped the campaign meanwhile. */
  private async claim(
    tx: TenantTx,
    campaignId: string,
    r: Item,
  ): Promise<'send' | 'skip' | 'stop'> {
    const c = await tx.mktCampaign.findUnique({
      where: { id: campaignId },
      select: { status: true },
    });
    if (c?.status !== 'sending') return 'stop';
    if (await tx.mktOptout.count({ where: { channel: 'email', address: r.address } })) {
      await tx.mktRecipient.updateMany({
        where: { id: r.id, status: 'pending' },
        data: { status: 'skipped' },
      });
      return 'skip';
    }
    const { count } = await tx.mktRecipient.updateMany({
      where: { id: r.id, status: 'pending', ...this.free() },
      data: { claimedAt: new Date() },
    });
    return count ? 'send' : 'skip';
  }

  private free() {
    return { OR: [{ claimedAt: null }, { claimedAt: { lt: new Date(Date.now() - CLAIM_MS) } }] };
  }

  /** After a batch: done, stopped, or queued again. */
  private async next(tx: TenantTx, campaignId: string, stalled: { seconds?: number } | null) {
    const c = await tx.mktCampaign.findUnique({ where: { id: campaignId } });
    if (c?.status !== 'sending' || (await this.campaigns.finishIfDone(tx, campaignId))) return;
    const stalls = stalled ? c.stalls + 1 : 0;
    if (stalls >= MAX_STALLS) return this.pause(tx, campaignId, 'MAIL_UNAVAILABLE');
    await tx.mktCampaign.update({ where: { id: campaignId }, data: { stalls } });
    const left = await tx.mktRecipient.count({ where: { campaignId, status: 'pending' } });
    const minutes = BACKOFF_MINUTES[Math.min(stalls, BACKOFF_MINUTES.length) - 1] ?? 0;
    const delay = stalled ? (stalled.seconds ?? minutes * 60) * 1000 : 0;
    await this.again(tx, campaignId, delay, `${left}:${stalls}`);
  }

  private async pause(tx: TenantTx, campaignId: string, reason: string): Promise<void> {
    await tx.mktCampaign.updateMany({
      where: { id: campaignId, status: 'sending' },
      data: { status: 'paused', pausedReason: reason, stalls: 0 },
    });
  }

  private async again(tx: TenantTx, campaignId: string, delayMs: number, step: string) {
    const runAt = new Date(Date.now() + delayMs);
    // A retry of the same step queues nothing. Two chains would still not send twice.
    const minute = Math.floor(runAt.getTime() / 60_000);
    await enqueue(
      tx,
      MKT_SEND_QUEUE,
      { campaignId },
      {
        runAt,
        dedupeKey: `mkt:${campaignId}:${step}:${minute}`,
      },
    );
  }

  /** Whoever scheduled the campaign, as the audit log has it, still holds what that took. */
  private async mayStillSend(tx: TenantTx, tenantId: string, campaignId: string) {
    const launch = await tx.auditLog.findFirst({
      where: { action: 'marketing.campaign.launched', entityId: campaignId },
      orderBy: [{ at: 'desc' }, { id: 'desc' }],
      select: { actorId: true },
    });
    if (!launch?.actorId) return false;
    const grants = await this.authz.grants(tx, tenantId, launch.actorId);
    return grants !== null && AuthzService.allows(grants, AUDIENCE_PERMISSION);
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
    const allowed = sub && isWritable(effectiveStatus(sub)) && modules.has('marketing');

    if (c.status === 'scheduled') {
      const audience = c.audience as Audience;
      let reason: string | null = allowed ? null : 'SUBSCRIPTION';
      const needed = audience.source === 'customers' ? 'sales' : 'crm';
      if (!reason && !modules.has(needed)) reason = 'MODULE_DISABLED';
      if (
        !reason &&
        audience.source === 'leads' &&
        !(await this.mayStillSend(tx, tenantId, c.id))
      ) {
        reason = 'PERMISSION_DENIED';
      }
      if (!reason) {
        try {
          await this.campaigns.materialize(tx, tenantId, campaignId, c.channel, audience, modules);
        } catch (err) {
          // Refused before anything was written: the reason is in the answer.
          if (!(err instanceof ConflictException)) throw err;
          reason = (err.getResponse() as { code: string }).code;
        }
      }
      if (reason) {
        // Nothing went out, so it is a draft again, saying why.
        await tx.mktCampaign.update({
          where: { id: campaignId },
          data: { status: 'draft', scheduledAt: null, pausedReason: reason },
        });
        return null;
      }
    } else if (!allowed) {
      await this.pause(tx, campaignId, 'SUBSCRIPTION');
      return null;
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
      where: { campaignId, status: 'pending', ...this.free() },
      select: { id: true, name: true, address: true },
      orderBy: { id: 'asc' },
      take: Math.min(BATCH, left),
    });
    if (recipients.length === 0) {
      // Either all done, or what is left is in another sender's hand: look again later.
      if (!(await this.campaigns.finishIfDone(tx, campaignId))) {
        await this.again(tx, campaignId, CLAIM_MS, 'held');
      }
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
