import {
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { clientIp } from '../common/client-ip.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { hashToken } from '../common/tokens.js';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { companyName } from './common.js';

interface Caller {
  ip?: string | undefined;
  header(name: string): string | undefined;
}

const notFound = () => new NotFoundException({ code: 'LINK_NOT_FOUND' });

/** `ab***@example.com`, `*******4567`: enough to recognise, not enough to collect. */
export function mask(address: string): string {
  const at = address.indexOf('@');
  if (at > 0) return `${address.slice(0, Math.min(2, at))}***${address.slice(at)}`;
  return `${'*'.repeat(Math.max(0, address.length - 4))}${address.slice(-4)}`;
}

/**
 * The unsubscribe link in every message. No session: the token is the only key, and it
 * stays good whatever happens to the company's subscription.
 */
@Controller('public/unsubscribe/:token')
export class UnsubscribeController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly limiter: RateLimiter,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private async inMessage<T>(
    req: Caller,
    token: string,
    fn: (
      tx: TenantTx,
      found: { tenantId: string; address: string; channel: 'email' | 'whatsapp' },
    ) => Promise<T>,
  ): Promise<T> {
    this.limiter.hit(`unsub:${clientIp(req, this.env.PROXY_SHARED_SECRET)}`, 60, 60 * 60 * 1000);
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw notFound();
    const hash = hashToken(token);
    const [row] = await this.prisma.client.$queryRaw<{ id: string | null }[]>`
      SELECT mkt_token_tenant(${hash}) AS id`;
    const tenantId = row?.id;
    if (!tenantId) throw notFound();
    return this.prisma.forTenant(tenantId, async (tx) => {
      const r = await tx.mktRecipient.findUnique({
        where: { tokenHash: hash },
        select: { address: true, campaign: { select: { channel: true } } },
      });
      if (!r) throw notFound();
      return fn(tx, { tenantId, address: r.address, channel: r.campaign.channel });
    });
  }

  private async view(
    tx: TenantTx,
    f: { tenantId: string; address: string; channel: 'email' | 'whatsapp' },
  ) {
    return {
      company: await companyName(tx, f.tenantId),
      address: mask(f.address),
      channel: f.channel,
      done: (await tx.mktOptout.count({ where: { channel: f.channel, address: f.address } })) > 0,
    };
  }

  @Get()
  show(@Req() req: Caller, @Param('token') token: string) {
    return this.inMessage(req, token, (tx, f) => this.view(tx, f));
  }

  /** A button, not the link itself: mail scanners open links. */
  @Post()
  @HttpCode(200)
  stop(@Req() req: Caller, @Param('token') token: string) {
    return this.inMessage(req, token, async (tx, f) => {
      await tx.mktOptout.createMany({
        data: [{ tenantId: f.tenantId, channel: f.channel, address: f.address, source: 'link' }],
        skipDuplicates: true,
      });
      return this.view(tx, f);
    });
  }
}
