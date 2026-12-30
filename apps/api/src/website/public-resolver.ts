import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { effectiveStatus, isWritable } from '../billing/subscription-status.js';
import { clientIp } from '../common/client-ip.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';

export interface PublicSite {
  tenantId: string;
  modules: Set<string>;
}

export interface Caller {
  ip?: string | undefined;
  header(name: string): string | undefined;
}

const HOUR = 60 * 60 * 1000;
const WRONG_COUPONS = 10;
const notFound = () => new NotFoundException({ code: 'SITE_NOT_FOUND' });

/**
 * The one way in for visitors, who have no session: from a published slug to its company.
 * Unpublished, switched off and suspended all look like an address nobody has.
 */
@Injectable()
export class PublicSiteResolver {
  constructor(
    private readonly prisma: PrismaService,
    private readonly limiter: RateLimiter,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async resolve(slug: string): Promise<PublicSite> {
    if (!/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(slug)) throw notFound();
    // Outside any company: the database function answers with an id and nothing else.
    const [row] = await this.prisma.client.$queryRaw<{ id: string | null }[]>`
      SELECT site_tenant(${slug}) AS id`;
    const tenantId = row?.id;
    if (!tenantId) throw notFound();
    const keys = await this.openModules(tenantId);
    if (!keys?.has('website')) throw notFound();
    return { tenantId, modules: keys };
  }

  /** The company's modules while its subscription is running, otherwise null. */
  async openModules(tenantId: string): Promise<Set<string> | null> {
    const { sub, modules } = await this.prisma.forTenant(tenantId, async (tx) => ({
      sub: await tx.subscription.findUnique({
        where: { tenantId },
        select: {
          status: true,
          trialEndsAt: true,
          currentPeriodEnd: true,
          suspendedAt: true,
          cancelledAt: true,
        },
      }),
      modules: await tx.tenantModule.findMany({ select: { moduleKey: true } }),
    }));
    if (!sub || !isWritable(effectiveStatus(sub))) return null;
    return new Set(modules.map((m) => m.moduleKey));
  }

  /** The shop's settings when it is open for business, otherwise null. */
  async openShop(tx: TenantTx, site: PublicSite) {
    if (!site.modules.has('shop')) return null;
    const settings = await tx.shopSettings.findUnique({ where: { tenantId: site.tenantId } });
    if (!settings?.isOpen) return null;
    const warehouse = await tx.warehouse.findUnique({
      where: { id: settings.warehouseId },
      select: { isActive: true },
    });
    return warehouse?.isActive ? settings : null;
  }

  /** Runs `fn` inside the company behind a site whose shop is open. */
  async inShop<T>(
    site: PublicSite,
    fn: (
      tx: TenantTx,
      settings: NonNullable<Awaited<ReturnType<PublicSiteResolver['openShop']>>>,
    ) => Promise<T>,
  ): Promise<T> {
    return this.prisma.forContext(
      { tenantId: site.tenantId },
      async (tx) => {
        const settings = await this.openShop(tx, site);
        if (!settings) throw new NotFoundException({ code: 'SHOP_CLOSED' });
        return fn(tx, settings);
      },
      // Orders of one company queue for their number.
      { timeout: 20_000, maxWait: 10_000 },
    );
  }

  limitIp(req: Caller, what: string, limit: number, windowMs = HOUR): void {
    this.limiter.hit(`${what}:${clientIp(req, this.env.PROXY_SHARED_SECRET)}`, limit, windowMs);
  }

  /**
   * Codes cannot be guessed at speed: after a few wrong ones an address is refused any answer
   * about a code, a right one included. Call it once the code has been looked up.
   */
  limitCouponGuess(req: Caller, wrong: boolean): void {
    const key = `shop-coupon:${clientIp(req, this.env.PROXY_SHARED_SECRET)}`;
    this.limiter.check(key, WRONG_COUPONS);
    if (wrong) this.limiter.hit(key, WRONG_COUPONS, 15 * 60 * 1000);
  }

  limitCompany(site: PublicSite, what: string, limit: number): void {
    this.limiter.hit(`${what}:tenant:${site.tenantId}`, limit, HOUR);
  }
}
