import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { z } from 'zod';
import { SessionGuard } from '../auth/session.guard.js';
import { requireOwn } from '../authz/branch-docs.js';
import { BranchScoped, branchScope, inBranchScope } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { clientIp } from '../common/client-ip.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { PublicSiteResolver, type Caller } from '../website/public-resolver.js';
import { ctxOf, inTenant, text, uuid } from './common.js';
import { QrService, TOKEN } from './qr.service.js';

const SendBody = z.strictObject({
  id: uuid,
  note: text(300).optional(),
  lines: z
    .array(
      z.strictObject({
        itemId: uuid,
        qty: z.number().int().min(1).max(20),
        optionIds: z.array(uuid).max(20).optional(),
        note: text(200).optional(),
      }),
    )
    .min(1)
    .max(30),
});
const LinkBody = z.strictObject({ renew: z.boolean().default(false) });
const BranchQuery = z.strictObject({ branchId: uuid });

type Guest = Caller & { header(name: string): string | undefined };

/** The menu a guest opens from the QR code on the table. The link's secret travels in a header. */
@Controller('public/table-menu')
export class PublicMenuController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sites: PublicSiteResolver,
    private readonly qr: QrService,
    private readonly limiter: RateLimiter,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private async inCompany<T>(
    req: Guest,
    fn: (tx: TenantTx, tenantId: string, token: string) => Promise<T>,
  ): Promise<T> {
    const gone = () => new NotFoundException({ code: 'QR_LINK_NOT_FOUND' });
    const token = req.header('x-table-token') ?? '';
    if (!TOKEN.test(token)) throw gone();
    const [row] = await this.prisma.client.$queryRaw<{ id: string | null }[]>`
      SELECT restaurant_qr_company(${token}) AS id`;
    const tenantId = row?.id;
    if (!tenantId) throw gone();
    const modules = await this.sites.openModules(tenantId);
    if (!modules?.has('restaurant')) throw gone();
    return this.prisma.forTenant(tenantId, (tx) => fn(tx, tenantId, token));
  }

  private limit(req: Caller, name: string, max: number) {
    this.limiter.hit(`${name}:${clientIp(req, this.env.PROXY_SHARED_SECRET)}`, max, 60_000);
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  view(@Req() req: Guest) {
    this.limit(req, 'table-menu', 60);
    return this.inCompany(req, (tx, tenantId, token) => this.qr.view(tx, tenantId, token));
  }

  @Post('requests')
  @HttpCode(201)
  send(@Req() req: Guest, @Body(new ZodPipe(SendBody)) body: z.infer<typeof SendBody>) {
    this.limit(req, 'table-menu-send', 10);
    return this.inCompany(req, (tx, tenantId, token) => this.qr.send(tx, tenantId, token, body));
  }

  @Get('requests/:id')
  @Header('Cache-Control', 'no-store')
  status(@Req() req: Guest, @Param('id', new ParseUUIDPipe()) id: string) {
    // The restaurant's Wi-Fi puts every waiting guest behind one address.
    this.limit(req, 'table-menu-status', 300);
    return this.inCompany(req, (tx, _, token) => this.qr.status(tx, token, id));
  }
}

/** Staff's side: the codes to print, and answering what guests sent. */
@Controller('restaurant')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('restaurant')
export class QrController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly qr: QrService,
  ) {}

  @Post('tables/:id/qr')
  @HttpCode(200)
  @RequirePermission('restaurant.settings.manage')
  @BranchScoped()
  async link(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(LinkBody)) body: z.infer<typeof LinkBody>,
  ) {
    const token = await inTenant(this.prisma, req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'restaurant_tables', id, 'TABLE_NOT_FOUND');
      return this.qr.link(tx, ctxOf(req), id, body.renew);
    });
    return { token };
  }

  @Get('qr-requests')
  @RequirePermission('restaurant.orders.view')
  @BranchScoped()
  pending(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(BranchQuery)) q: z.infer<typeof BranchQuery>,
  ) {
    if (!inBranchScope(branchScope(req), q.branchId)) {
      throw new NotFoundException({ code: 'BRANCH_NOT_FOUND' });
    }
    return inTenant(this.prisma, req, (tx) => this.qr.pending(tx, q.branchId));
  }

  @Post('qr-requests/:id/accept')
  @HttpCode(200)
  @RequirePermission('restaurant.orders.manage')
  @BranchScoped()
  accept(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return inTenant(this.prisma, req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'restaurant_qr_requests', id, 'QR_REQUEST_NOT_FOUND');
      return this.qr.accept(tx, ctxOf(req), id);
    });
  }

  @Post('qr-requests/:id/reject')
  @HttpCode(204)
  @RequirePermission('restaurant.orders.manage')
  @BranchScoped()
  async reject(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await inTenant(this.prisma, req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'restaurant_qr_requests', id, 'QR_REQUEST_NOT_FOUND');
      await this.qr.reject(tx, ctxOf(req), id);
    });
  }
}
