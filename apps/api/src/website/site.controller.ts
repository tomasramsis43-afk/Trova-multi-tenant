import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { SessionGuard } from '../auth/session.guard.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { audit, ctxOf, inTenant, isDuplicate, PHONE, text, uuid } from './common.js';
import { ImageBody, ImageService } from './image.service.js';
import { SiteService } from './site.service.js';

const optional = (max: number) => text(max).nullable();

/** An https link to one of these hosts or their subdomains, normalised. */
const linkTo = (hosts: string[]) =>
  z
    .string()
    .trim()
    .max(500)
    .transform((value, ctx) => {
      let url: URL | null = null;
      try {
        url = new URL(value);
      } catch {
        // not a URL at all
      }
      if (
        !url ||
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        url.port ||
        !hosts.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`))
      ) {
        ctx.addIssue({ code: 'custom', message: 'link' });
        return z.NEVER;
      }
      return url.href;
    });

const SiteBody = z.strictObject({
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/),
  isPublished: z.boolean(),
  name: text(80),
  tagline: optional(160),
  about: optional(4000),
  accent: z.string().regex(/^#[0-9a-f]{6}$/),
  logoId: uuid.nullable(),
  coverId: uuid.nullable(),
  services: z
    .array(
      z.strictObject({
        title: text(80),
        text: z.string().trim().max(400),
        imageId: uuid.nullable(),
      }),
    )
    .max(12),
  phone: PHONE.nullable(),
  whatsapp: PHONE.nullable(),
  email: z.email().max(200).nullable(),
  address: optional(300),
  mapUrl: linkTo([
    'google.com',
    'goo.gl',
    'maps.app.goo.gl',
    'openstreetmap.org',
    'maps.apple.com',
  ]).nullable(),
  hours: optional(300),
  social: z.strictObject({
    instagram: linkTo(['instagram.com']).optional(),
    x: linkTo(['x.com', 'twitter.com']).optional(),
    facebook: linkTo(['facebook.com', 'fb.com']).optional(),
    tiktok: linkTo(['tiktok.com']).optional(),
    snapchat: linkTo(['snapchat.com']).optional(),
    youtube: linkTo(['youtube.com', 'youtu.be']).optional(),
  }),
  showLegal: z.boolean(),
  contactForm: z.boolean(),
});

const PageFields = {
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,58}[a-z0-9]$/),
  title: text(120),
  body: z.string().max(20000),
  isPublished: z.boolean(),
  position: z.number().int().min(0).max(1_000_000),
};
const PageBody = z.strictObject({
  ...PageFields,
  body: PageFields.body.default(''),
  isPublished: PageFields.isPublished.default(false),
  position: PageFields.position.optional(),
});
const PagePatch = z
  .strictObject(PageFields)
  .partial()
  .refine((b) => Object.keys(b).length > 0);

const MessagesQuery = z.strictObject({
  done: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
const MessagePatch = z.strictObject({ isDone: z.boolean() });

@Controller('site')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('website')
export class SiteController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly site: SiteService,
    private readonly images: ImageService,
  ) {}

  @Get()
  @RequirePermission('website.site.view')
  async get(@Req() req: AuthzRequest, @Res() res: Response): Promise<void> {
    // Written by hand: Nest sends an empty body for null.
    res.json(await inTenant(this.prisma, req, (tx) => this.site.get(tx)));
  }

  @Put()
  @RequirePermission('website.site.manage')
  async save(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SiteBody)) body: z.infer<typeof SiteBody>,
  ) {
    try {
      return await inTenant(this.prisma, req, (tx) => this.site.save(tx, ctxOf(req), body));
    } catch (err) {
      // The only unique value here is the slug. Whose it is stays unsaid.
      if (isDuplicate(err)) throw new ConflictException({ code: 'SITE_SLUG_TAKEN' });
      throw err;
    }
  }

  // ---------- pages ----------

  @Get('pages')
  @RequirePermission('website.site.view')
  pages(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, (tx) => this.site.pages(tx));
  }

  @Post('pages')
  @HttpCode(201)
  @RequirePermission('website.site.manage')
  addPage(@Req() req: AuthzRequest, @Body(new ZodPipe(PageBody)) body: z.infer<typeof PageBody>) {
    return this.writePage(() =>
      inTenant(this.prisma, req, (tx) => this.site.addPage(tx, ctxOf(req), body)),
    );
  }

  @Patch('pages/:id')
  @RequirePermission('website.site.manage')
  updatePage(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(PagePatch)) body: z.infer<typeof PagePatch>,
  ) {
    return this.writePage(() =>
      inTenant(this.prisma, req, (tx) => this.site.updatePage(tx, ctxOf(req), id, body)),
    );
  }

  @Delete('pages/:id')
  @HttpCode(204)
  @RequirePermission('website.site.manage')
  async removePage(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await inTenant(this.prisma, req, (tx) => this.site.removePage(tx, ctxOf(req), id));
  }

  private async writePage<T>(write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'PAGE_SLUG_TAKEN' });
      throw err;
    }
  }

  // ---------- visitor messages ----------

  @Get('messages')
  @RequirePermission('website.messages.manage')
  messages(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(MessagesQuery)) q: z.infer<typeof MessagesQuery>,
  ) {
    return inTenant(this.prisma, req, (tx) =>
      tx.siteMessage.findMany({
        where: q.done ? { isDone: q.done === 'true' } : {},
        select: {
          id: true,
          name: true,
          phone: true,
          email: true,
          body: true,
          isDone: true,
          createdAt: true,
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: q.limit,
      }),
    );
  }

  @Patch('messages/:id')
  @RequirePermission('website.messages.manage')
  async markMessage(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(MessagePatch)) body: z.infer<typeof MessagePatch>,
  ) {
    await inTenant(this.prisma, req, async (tx) => {
      const { count } = await tx.siteMessage.updateMany({ where: { id }, data: body });
      if (!count) throw new NotFoundException({ code: 'MESSAGE_NOT_FOUND' });
      await audit(tx, ctxOf(req), 'website.message.update', 'site_message', id, body);
    });
    return { id };
  }

  @Delete('messages/:id')
  @HttpCode(204)
  @RequirePermission('website.messages.manage')
  async removeMessage(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await inTenant(this.prisma, req, async (tx) => {
      const { count } = await tx.siteMessage.deleteMany({ where: { id } });
      if (!count) throw new NotFoundException({ code: 'MESSAGE_NOT_FOUND' });
      await audit(tx, ctxOf(req), 'website.message.delete', 'site_message', id);
    });
  }

  // ---------- pictures ----------

  @Post('images')
  @HttpCode(201)
  @RequirePermission('website.site.manage')
  upload(@Req() req: AuthzRequest, @Body(new ZodPipe(ImageBody)) b: z.infer<typeof ImageBody>) {
    return inTenant(this.prisma, req, (tx) => this.images.store(tx, ctxOf(req), b.data));
  }

  @Get('images/:id')
  @RequirePermission('website.site.view')
  async image(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res() res: Response,
  ): Promise<void> {
    const image = await inTenant(this.prisma, req, (tx) => this.images.read(tx, id));
    this.images.send(res, image, 'private');
  }
}
