import {
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { DateOnly } from '../accounting/dates.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { PHONE, text, uuid } from '../website/common.js';
import { PublicSiteResolver, type Caller, type PublicSite } from '../website/public-resolver.js';
import { BookingRequestsService, webBookingsOn } from './requests.service.js';

const FormQuery = z
  .strictObject({ arrival: DateOnly.optional(), departure: DateOnly.optional() })
  .refine((q) => !q.departure || Boolean(q.arrival), { path: ['arrival'] });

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
    typeId: uuid,
    arrival: DateOnly,
    departure: DateOnly,
    guests: z.number().int().min(1).max(20),
    note: text(300).nullable().default(null),
    website: z.string().max(500).optional(),
  })
  // Enough digits to call back.
  .refine((b) => b.phone.replace(/\D/g, '').length >= 8, { path: ['phone'] });

/** «احجز» on a company's website: no session, anyone on the internet. */
@Controller('public/sites/:slug')
export class PublicBookingController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sites: PublicSiteResolver,
    private readonly requests: BookingRequestsService,
  ) {}

  /** Inside the company, only while it takes requests. */
  private inHotel<T>(site: PublicSite, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forTenant(site.tenantId, async (tx) => {
      if (!(await webBookingsOn(tx, site.modules, site.tenantId))) {
        throw new NotFoundException({ code: 'BOOKING_OFF' });
      }
      return fn(tx);
    });
  }

  @Get('booking')
  async form(
    @Param('slug') slug: string,
    @Req() req: Caller,
    @Query(new ZodPipe(FormQuery)) q: z.infer<typeof FormQuery>,
  ) {
    this.sites.limitIp(req, 'site-booking-form', 120);
    const site = await this.sites.resolve(slug);
    return this.inHotel(site, (tx) =>
      this.requests.form(tx, site.tenantId, q.arrival, q.departure),
    );
  }

  @Post('booking-requests')
  @HttpCode(201)
  async request(
    @Param('slug') slug: string,
    @Req() req: Caller,
    @Body(new ZodPipe(RequestBody)) body: z.infer<typeof RequestBody>,
  ) {
    this.sites.limitIp(req, 'site-booking', 5);
    const site = await this.sites.resolve(slug);
    const { website, ...request } = body;
    return this.inHotel(site, async (tx) => {
      // A filled honeypot is answered like a real request and forgotten.
      if (website) return {};
      this.sites.limitCompany(site, 'site-booking', 100);
      await this.requests.receive(tx, site.tenantId, request);
      return {};
    });
  }
}
