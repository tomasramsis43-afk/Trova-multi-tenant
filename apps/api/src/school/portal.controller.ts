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
import type { TenantTx } from '@trova/db';
import { z } from 'zod';
import { clientIp } from '../common/client-ip.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { hashLink } from '../real-estate/portal.service.js';
import { text } from '../website/common.js';
import { PublicSiteResolver, type Caller } from '../website/public-resolver.js';
import { GuardianPortalService } from './portal.service.js';

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const MessageBody = z.strictObject({ body: text(1000) });

type Request = Caller & { header(name: string): string | undefined };

/** A guardian's own page: opened by its link alone. The link's secret travels in a header. */
@Controller('public/guardian-portal')
export class PublicGuardianPortalController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sites: PublicSiteResolver,
    private readonly portal: GuardianPortalService,
    private readonly limiter: RateLimiter,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private async inCompany<T>(
    req: Request,
    fn: (tx: TenantTx, tenantId: string, tokenHash: string) => Promise<T>,
  ): Promise<T> {
    const gone = () => new NotFoundException({ code: 'PORTAL_LINK_NOT_FOUND' });
    const token = req.header('x-guardian-token') ?? '';
    if (!TOKEN.test(token)) throw gone();
    const tokenHash = hashLink(token);
    const [row] = await this.prisma.client.$queryRaw<{ id: string | null }[]>`
      SELECT sc_guardian_link_company(${tokenHash}) AS id`;
    const tenantId = row?.id;
    if (!tenantId) throw gone();
    const modules = await this.sites.openModules(tenantId);
    if (!modules?.has('school')) throw gone();
    return this.prisma.forTenant(tenantId, (tx) => fn(tx, tenantId, tokenHash));
  }

  private limit(req: Caller, name: string, max: number) {
    this.limiter.hit(`${name}:${clientIp(req, this.env.PROXY_SHARED_SECRET)}`, max, 60_000);
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  view(@Req() req: Request) {
    this.limit(req, 'guardian-portal', 30);
    return this.inCompany(req, (tx, tenantId, hash) => this.portal.view(tx, tenantId, hash));
  }

  @Post('messages')
  @HttpCode(201)
  async write(
    @Req() req: Request,
    @Body(new ZodPipe(MessageBody)) body: z.infer<typeof MessageBody>,
  ) {
    this.limit(req, 'guardian-portal-message', 5);
    await this.inCompany(req, (tx, tenantId, hash) =>
      this.portal.write(tx, tenantId, hash, body.body),
    );
    return {};
  }
}
