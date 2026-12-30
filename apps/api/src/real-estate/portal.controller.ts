import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Post,
  Req,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { clientIp } from '../common/client-ip.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { text } from '../website/common.js';
import { PublicSiteResolver, type Caller } from '../website/public-resolver.js';
import { PortalService, hashLink } from './portal.service.js';

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const RequestBody = z.strictObject({
  title: text(160),
  details: text(1000).nullable().default(null),
});

/** The tenant's own page: opened by its link alone. The link's secret travels in a header. */
@Controller('public/tenant-portal')
export class PublicTenantPortalController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sites: PublicSiteResolver,
    private readonly portal: PortalService,
    private readonly limiter: RateLimiter,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private async inCompany<T>(
    req: Caller & { header(name: string): string | undefined },
    fn: (tx: TenantTx, tenantId: string, tokenHash: string) => Promise<T>,
  ): Promise<T> {
    const gone = () => new NotFoundException({ code: 'PORTAL_LINK_NOT_FOUND' });
    const token = req.header('x-tenant-token') ?? '';
    if (!TOKEN.test(token)) throw gone();
    const tokenHash = hashLink(token);
    const [row] = await this.prisma.client.$queryRaw<{ id: string | null }[]>`
      SELECT re_tenant_link_company(${tokenHash}) AS id`;
    const tenantId = row?.id;
    if (!tenantId) throw gone();
    const modules = await this.sites.openModules(tenantId);
    if (!modules?.has('real_estate')) throw gone();
    return this.prisma.forTenant(tenantId, (tx) => fn(tx, tenantId, tokenHash));
  }

  private limit(req: Caller, name: string, max: number) {
    this.limiter.hit(`${name}:${clientIp(req, this.env.PROXY_SHARED_SECRET)}`, max, 60_000);
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  view(@Req() req: Caller & { header(name: string): string | undefined }) {
    this.limit(req, 'tenant-portal', 30);
    return this.inCompany(req, (tx, tenantId, hash) => this.portal.view(tx, tenantId, hash));
  }

  @Post('requests')
  @HttpCode(201)
  async request(
    @Req() req: Caller & { header(name: string): string | undefined },
    @Body(new ZodPipe(RequestBody)) body: z.infer<typeof RequestBody>,
  ) {
    this.limit(req, 'tenant-portal-request', 5);
    await this.inCompany(req, (tx, tenantId, hash) =>
      this.portal.request(tx, tenantId, hash, body),
    );
    return {};
  }
}
