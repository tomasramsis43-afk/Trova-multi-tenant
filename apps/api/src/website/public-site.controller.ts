import {
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { webRequestsOn } from '../clinic/requests.service.js';
import { webBookingsOn } from '../hotel/requests.service.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { NotifyService } from '../notifications/notify.service.js';
import { shopFront } from '../shop/catalogue.js';
import { PHONE, text } from './common.js';
import { ImageService, serviceImageIds } from './image.service.js';
import { PublicSiteResolver, type Caller, type PublicSite } from './public-resolver.js';

const MessageBody = z
  .strictObject({
    name: text(120),
    phone: PHONE.nullable(),
    email: z.email().max(200).nullable(),
    body: z.string().trim().min(5).max(2000),
    website: z.string().max(500).optional(),
  })
  .refine((m) => m.phone !== null || m.email !== null, { path: ['phone'] });

/** No session, no CSRF, no cookies: anyone on the internet calls these. */
@Controller('public/sites/:slug')
export class PublicSiteController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sites: PublicSiteResolver,
    private readonly images: ImageService,
    private readonly notices: NotifyService,
  ) {}

  private async inSite<T>(
    slug: string,
    fn: (tx: TenantTx, site: PublicSite) => Promise<T>,
  ): Promise<T> {
    const site = await this.sites.resolve(slug);
    return this.prisma.forTenant(site.tenantId, (tx) => fn(tx, site));
  }

  @Get()
  home(@Param('slug') slug: string) {
    return this.inSite(slug, async (tx, site) => {
      const s = await tx.site.findUniqueOrThrow({ where: { tenantId: site.tenantId } });
      const tenant = s.showLegal
        ? await tx.tenant.findUniqueOrThrow({
            where: { id: site.tenantId },
            select: { legalName: true, crNumber: true, vatNumber: true },
          })
        : null;
      const pages = await tx.sitePage.findMany({
        where: { isPublished: true },
        select: { slug: true, title: true },
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
      });
      const settings = await this.sites.openShop(tx, site);
      return {
        name: s.name,
        tagline: s.tagline,
        about: s.about,
        accent: s.accent,
        logoId: s.logoId,
        coverId: s.coverId,
        services: s.services,
        phone: s.phone,
        whatsapp: s.whatsapp,
        email: s.email,
        address: s.address,
        mapUrl: s.mapUrl,
        hours: s.hours,
        social: s.social,
        contactForm: s.contactForm,
        appointments: await webRequestsOn(tx, site.modules, site.tenantId),
        booking: await webBookingsOn(tx, site.modules, site.tenantId),
        legal: tenant,
        pages,
        shop: settings ? await shopFront(tx, site.tenantId, settings) : null,
      };
    });
  }

  @Get('pages/:page')
  page(@Param('slug') slug: string, @Param('page') page: string) {
    return this.inSite(slug, async (tx) => {
      const found = await tx.sitePage.findFirst({
        where: { slug: page.slice(0, 60), isPublished: true },
        select: { slug: true, title: true, body: true },
      });
      if (!found) throw new NotFoundException({ code: 'PAGE_NOT_FOUND' });
      return found;
    });
  }

  /** Only pictures the public pages show: an upload nobody published stays private. */
  @Get('images/:id')
  async image(
    @Param('slug') slug: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res() res: Response,
  ): Promise<void> {
    const image = await this.inSite(slug, async (tx, site) => {
      const s = await tx.site.findUniqueOrThrow({
        where: { tenantId: site.tenantId },
        select: { logoId: true, coverId: true, services: true },
      });
      let shown = [s.logoId, s.coverId, ...serviceImageIds(s.services)].includes(id);
      if (!shown && (await this.sites.openShop(tx, site))) {
        shown =
          (await tx.shopProductImage.count({
            where: { imageId: id, product: { isPublished: true } },
          })) > 0;
      }
      if (!shown) throw new NotFoundException({ code: 'IMAGE_NOT_FOUND' });
      return this.images.read(tx, id);
    });
    this.images.send(res, image, 'public');
  }

  @Post('messages')
  @HttpCode(201)
  async message(
    @Param('slug') slug: string,
    @Req() req: Caller,
    @Body(new ZodPipe(MessageBody)) body: z.infer<typeof MessageBody>,
  ) {
    this.sites.limitIp(req, 'site-message', 5);
    const site = await this.sites.resolve(slug);
    const { website, ...message } = body;
    if (website) return {};
    this.sites.limitCompany(site, 'site-message', 100);
    await this.prisma.forTenant(site.tenantId, async (tx) => {
      const s = await tx.site.findUniqueOrThrow({
        where: { tenantId: site.tenantId },
        select: { contactForm: true },
      });
      if (!s.contactForm) throw new NotFoundException({ code: 'CONTACT_FORM_OFF' });
      await tx.siteMessage.createMany({ data: [{ ...message, tenantId: site.tenantId }] });
      await this.notices.notify(
        tx,
        site.tenantId,
        await this.notices.holders(tx, site.tenantId, 'website.messages.manage'),
        {
          kind: 'site.message',
          titleAr: 'رسالة جديدة من زوار الموقع',
          titleEn: 'New message from a website visitor',
          link: '/site/messages',
        },
      );
    });
    return {};
  }
}
