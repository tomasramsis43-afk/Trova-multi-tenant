import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { MktChannel, TenantTx } from '@trova/db';
import { randomUUID } from 'node:crypto';
import { hashToken } from '../common/tokens.js';
import { ENV, type Env } from '../config/env.js';
import { enqueue } from '../jobs/queue.js';
import { normalizeEmail, normalizePhone } from './addresses.js';
import { audit, type Audience, type Ctx } from './common.js';
import { unsubscribeToken } from './token.js';

export const MKT_SEND_QUEUE = 'marketing.send';
export const MAX_RECIPIENTS = 2_000;
/** More records than this are refused rather than cut without saying. */
const MAX_RECORDS = 20_000;

export interface Contact {
  name: string;
  address: string;
}

export interface AudienceResult {
  contacts: Contact[];
  /** Records without a usable address for this channel. */
  noAddress: number;
  optedOut: number;
  duplicates: number;
}

export interface CampaignInput {
  name: string;
  channel: MktChannel;
  subject?: string | null;
  body: string;
  replyTo?: string | null;
  audience: Audience;
}

@Injectable()
export class CampaignsService {
  constructor(@Inject(ENV) private readonly env: Env) {}

  /** Who a campaign would reach now: one message per address, the opted-out left out. */
  async resolveAudience(
    tx: TenantTx,
    tenantId: string,
    channel: MktChannel,
    audience: Audience,
    modules: ReadonlySet<string>,
  ): Promise<AudienceResult> {
    const { rows, without } = await this.records(tx, channel, audience, modules);
    const { countryCode } = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { countryCode: true },
    });
    const optouts = new Set(
      (await tx.mktOptout.findMany({ where: { channel }, select: { address: true } })).map(
        (o) => o.address,
      ),
    );
    const seen = new Set<string>();
    const result: AudienceResult = { contacts: [], noAddress: without, optedOut: 0, duplicates: 0 };
    for (const r of rows) {
      const address =
        channel === 'email' ? normalizeEmail(r.raw) : normalizePhone(r.raw, countryCode);
      if (!address) result.noAddress++;
      else if (seen.has(address)) result.duplicates++;
      else {
        seen.add(address);
        if (optouts.has(address)) result.optedOut++;
        else result.contacts.push({ name: r.name, address });
      }
    }
    return result;
  }

  /** Records with something in the channel's field, and how many have nothing there. */
  private async records(
    tx: TenantTx,
    channel: MktChannel,
    audience: Audience,
    modules: ReadonlySet<string>,
  ) {
    const need = audience.source === 'customers' ? 'sales' : 'crm';
    if (!modules.has(need)) throw new ForbiddenException({ code: 'MODULE_DISABLED', module: need });
    const take = MAX_RECORDS + 1;
    const has = channel === 'email' ? { email: { not: null } } : { phone: { not: null } };
    let total: number;
    let rows: { name: string; raw: string | null }[];
    if (audience.source === 'customers') {
      const where = { isActive: true };
      total = await tx.customer.count({ where });
      const list = await tx.customer.findMany({
        where: { ...where, ...has },
        select: { nameAr: true, email: true, phone: true },
        orderBy: { code: 'asc' },
        take,
      });
      rows = list.map((c) => ({ name: c.nameAr, raw: channel === 'email' ? c.email : c.phone }));
    } else {
      const where = {
        ...(audience.status ? { status: audience.status } : {}),
        ...(audience.leadSource ? { source: audience.leadSource } : {}),
      };
      total = await tx.crmLead.count({ where });
      const list = await tx.crmLead.findMany({
        where: { ...where, ...has },
        select: { contactName: true, title: true, email: true, phone: true },
        orderBy: { id: 'asc' },
        take,
      });
      rows = list.map((l) => ({
        name: l.contactName ?? l.title,
        raw: channel === 'email' ? l.email : l.phone,
      }));
    }
    if (rows.length > MAX_RECORDS) this.tooMany();
    return { rows, without: total - rows.length };
  }

  private tooMany(): never {
    throw new ConflictException({ code: 'TOO_MANY_RECIPIENTS', max: MAX_RECIPIENTS });
  }

  checkSize(contacts: Contact[]): void {
    if (contacts.length === 0) throw new ConflictException({ code: 'NO_RECIPIENTS' });
    if (contacts.length > MAX_RECIPIENTS) this.tooMany();
  }

  async lock(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM mkt_campaigns WHERE id = ${id}::uuid FOR UPDATE`;
    const campaign = await tx.mktCampaign.findUnique({ where: { id } });
    if (!campaign) throw new NotFoundException({ code: 'CAMPAIGN_NOT_FOUND' });
    return campaign;
  }

  private check(input: CampaignInput): void {
    if (input.channel === 'email' && !input.subject) {
      throw new BadRequestException({ code: 'SUBJECT_REQUIRED' });
    }
  }

  private data(input: CampaignInput) {
    return {
      name: input.name,
      channel: input.channel,
      subject: input.channel === 'email' ? (input.subject ?? null) : null,
      body: input.body,
      replyTo: input.channel === 'email' ? (input.replyTo ?? null) : null,
      audience: input.audience,
    };
  }

  async create(tx: TenantTx, ctx: Ctx, input: CampaignInput) {
    this.check(input);
    const c = await tx.mktCampaign.create({
      data: { ...this.data(input), tenantId: ctx.tenantId, createdBy: ctx.userId },
    });
    await audit(tx, ctx, 'campaign.created', 'mkt_campaign', c.id, { name: c.name });
    return c;
  }

  async update(tx: TenantTx, ctx: Ctx, id: string, input: CampaignInput) {
    this.check(input);
    const current = await this.lock(tx, id);
    if (current.status !== 'draft') throw new ConflictException({ code: 'CAMPAIGN_NOT_DRAFT' });
    const c = await tx.mktCampaign.update({
      where: { id },
      data: { ...this.data(input), pausedReason: null },
    });
    await audit(tx, ctx, 'campaign.updated', 'mkt_campaign', id, { name: c.name });
    return c;
  }

  async remove(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    const c = await this.lock(tx, id);
    if (c.status !== 'draft') throw new ConflictException({ code: 'CAMPAIGN_NOT_DRAFT' });
    await tx.mktCampaign.delete({ where: { id } });
    await audit(tx, ctx, 'campaign.deleted', 'mkt_campaign', id, { name: c.name });
  }

  /** Freezes the recipient list and marks the campaign as going out. Call with it locked. */
  async materialize(
    tx: TenantTx,
    tenantId: string,
    id: string,
    channel: MktChannel,
    audience: Audience,
    modules: ReadonlySet<string>,
  ): Promise<number> {
    const { contacts } = await this.resolveAudience(tx, tenantId, channel, audience, modules);
    this.checkSize(contacts);
    await tx.mktRecipient.createMany({
      data: contacts.map((c) => {
        const rid = randomUUID();
        return {
          id: rid,
          tenantId,
          campaignId: id,
          channel,
          name: c.name,
          address: c.address,
          tokenHash: hashToken(unsubscribeToken(this.env.FIELD_ENCRYPTION_KEY, rid)),
        };
      }),
    });
    await tx.mktCampaign.update({
      where: { id },
      data: { status: 'sending', startedAt: new Date(), pausedReason: null, stalls: 0 },
    });
    return contacts.length;
  }

  /** Sends now, or at `scheduledAt`. */
  async launch(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    modules: ReadonlySet<string>,
    scheduledAt: Date | null,
    allow: (audience: Audience) => void,
  ) {
    const c = await this.lock(tx, id);
    if (c.status !== 'draft') throw new ConflictException({ code: 'CAMPAIGN_NOT_DRAFT' });
    const audience = c.audience as Audience;
    allow(audience);
    if (scheduledAt) {
      if (scheduledAt.getTime() < Date.now() + 60_000) {
        throw new BadRequestException({ code: 'SCHEDULE_IN_PAST' });
      }
      // Fails now rather than at the hour it was meant to go.
      const { contacts } = await this.resolveAudience(
        tx,
        ctx.tenantId,
        c.channel,
        audience,
        modules,
      );
      this.checkSize(contacts);
      await tx.mktCampaign.update({
        where: { id },
        data: { status: 'scheduled', scheduledAt, pausedReason: null },
      });
      await enqueue(
        tx,
        MKT_SEND_QUEUE,
        { campaignId: id },
        {
          runAt: scheduledAt,
          dedupeKey: `mkt:${id}:at:${scheduledAt.getTime()}`,
        },
      );
    } else {
      await this.materialize(tx, ctx.tenantId, id, c.channel, audience, modules);
      if (c.channel === 'email') {
        await enqueue(tx, MKT_SEND_QUEUE, { campaignId: id }, { dedupeKey: `mkt:${id}:start` });
      }
    }
    await audit(tx, ctx, 'campaign.launched', 'mkt_campaign', id, {
      scheduledAt: scheduledAt?.toISOString() ?? null,
    });
  }

  /** A scheduled campaign goes back to draft; one already going out stops for good. */
  async cancel(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    const c = await this.lock(tx, id);
    if (c.status === 'scheduled') {
      await tx.mktCampaign.update({ where: { id }, data: { status: 'draft', scheduledAt: null } });
    } else if (c.status === 'sending' || c.status === 'paused') {
      await tx.mktCampaign.update({
        where: { id },
        data: { status: 'cancelled', finishedAt: new Date() },
      });
    } else {
      throw new ConflictException({ code: 'CAMPAIGN_NOT_ACTIVE' });
    }
    await audit(tx, ctx, 'campaign.cancelled', 'mkt_campaign', id, { from: c.status });
  }

  /** A campaign that stopped by itself goes on from where it was. */
  async resume(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    const c = await this.lock(tx, id);
    if (c.status !== 'paused') throw new ConflictException({ code: 'CAMPAIGN_NOT_ACTIVE' });
    await tx.mktCampaign.update({
      where: { id },
      data: { status: 'sending', pausedReason: null, stalls: 0 },
    });
    await enqueue(
      tx,
      MKT_SEND_QUEUE,
      { campaignId: id },
      {
        dedupeKey: `mkt:${id}:resume:${Date.now()}`,
      },
    );
    await audit(tx, ctx, 'campaign.resumed', 'mkt_campaign', id, {});
  }

  /** Closes a campaign with nothing left to send. */
  async finishIfDone(tx: TenantTx, id: string): Promise<boolean> {
    if (await tx.mktRecipient.count({ where: { campaignId: id, status: 'pending' } })) return false;
    await tx.mktCampaign.updateMany({
      where: { id, status: 'sending' },
      data: { status: 'sent', finishedAt: new Date() },
    });
    return true;
  }

  async counts(tx: TenantTx, ids: string[]) {
    const rows = await tx.mktRecipient.groupBy({
      by: ['campaignId', 'status'],
      where: { campaignId: { in: ids } },
      _count: { _all: true },
    });
    return (id: string) => {
      const c = { pending: 0, sent: 0, failed: 0, skipped: 0 };
      for (const r of rows) if (r.campaignId === id) c[r.status] = r._count._all;
      return c;
    };
  }
}
