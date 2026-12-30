import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { DateOnly } from '../accounting/dates.js';
import { clientIp } from '../common/client-ip.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { PHONE, text, uuid } from '../website/common.js';
import { PublicSiteResolver, type Caller, type PublicSite } from '../website/public-resolver.js';
import { CallsService, hashToken } from './calls.service.js';
import { AppointmentRequestsService, webRequestsOn } from './requests.service.js';

const RequestBody = z
  .strictObject({
    // A name goes into a message the desk sends: no links, no extra lines.
    name: z
      .string()
      .trim()
      .min(2)
      .max(120)
      .refine((v) => !/[\r\n/\\]|https?:|www\./i.test(v)),
    phone: PHONE,
    doctorId: uuid.optional(),
    departmentId: uuid.optional(),
    date: DateOnly,
    part: z.enum(['any', 'morning', 'afternoon', 'evening']),
    note: text(300).nullable().default(null),
    website: z.string().max(500).optional(),
  })
  .refine((b) => !(b.doctorId && b.departmentId), { path: ['departmentId'] })
  // Enough digits to call back.
  .refine((b) => b.phone.replace(/\D/g, '').length >= 8, { path: ['phone'] });

/** «طلب موعد» on a company's website: no session, anyone on the internet. */
@Controller('public/sites/:slug')
export class PublicAppointmentsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sites: PublicSiteResolver,
    private readonly requests: AppointmentRequestsService,
  ) {}

  /** Inside the company, only while it takes requests. */
  private inClinic<T>(site: PublicSite, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forTenant(site.tenantId, async (tx) => {
      if (!(await webRequestsOn(tx, site.modules, site.tenantId))) {
        throw new NotFoundException({ code: 'APPOINTMENTS_OFF' });
      }
      return fn(tx);
    });
  }

  @Get('appointments')
  async form(@Param('slug') slug: string) {
    const site = await this.sites.resolve(slug);
    return this.inClinic(site, (tx) => this.requests.form(tx, site.tenantId));
  }

  @Post('appointment-requests')
  @HttpCode(201)
  async request(
    @Param('slug') slug: string,
    @Req() req: Caller,
    @Body(new ZodPipe(RequestBody)) body: z.infer<typeof RequestBody>,
  ) {
    this.sites.limitIp(req, 'site-appointment', 5);
    const site = await this.sites.resolve(slug);
    const { website, ...request } = body;
    return this.inClinic(site, async (tx) => {
      // A filled honeypot is answered like a real request and forgotten.
      if (website) return {};
      this.sites.limitCompany(site, 'site-appointment', 100);
      await this.requests.receive(tx, site.tenantId, request);
      return {};
    });
  }
}

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** The waiting-room screen: opened by its link alone. The link's secret travels in a header. */
@Controller('public/queue-display')
export class PublicDisplayController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sites: PublicSiteResolver,
    private readonly calls: CallsService,
    private readonly limiter: RateLimiter,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Get()
  async screen(@Req() req: Caller) {
    // Several screens of one place share an address, each asking every few seconds.
    this.limiter.hit(`call-display:${clientIp(req, this.env.PROXY_SHARED_SECRET)}`, 120, 60_000);
    // Unknown, revoked, lapsed: all one answer.
    const gone = () => new NotFoundException({ code: 'DISPLAY_NOT_FOUND' });
    const token = req.header('x-display-token') ?? '';
    if (!TOKEN.test(token)) throw gone();
    const tokenHash = hashToken(token);
    const [row] = await this.prisma.client.$queryRaw<{ id: string | null }[]>`
      SELECT call_display_tenant(${tokenHash}) AS id`;
    const tenantId = row?.id;
    if (!tenantId) throw gone();
    const modules = await this.sites.openModules(tenantId);
    if (!modules?.has('clinic')) throw gone();
    return this.prisma.forTenant(tenantId, async (tx) => {
      const display = await tx.clinicCallDisplay.findFirst({
        where: { tokenHash, revokedAt: null },
        select: { branchId: true },
      });
      if (!display) throw gone();
      const open = await tx.branch.count({ where: { id: display.branchId, isActive: true } });
      if (!open) throw gone();
      return this.calls.screen(tx, tenantId, display.branchId);
    });
  }
}
