import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { audit, lockFor, type Ctx } from './common.js';
import { ImageService, serviceImageIds } from './image.service.js';

export const MAX_PAGES = 20;

/** Addresses that would look like Trova's own, or be needed by it later. */
export const RESERVED_SLUGS = new Set(
  (
    'www api admin app apps trova login logout signin signup register account accounts support ' +
    'help shop store platform site sites web mail email static assets cdn blog docs status ' +
    'billing pay payment secure security auth root system test demo dashboard'
  ).split(' '),
);

export interface SiteInput {
  slug: string;
  isPublished: boolean;
  name: string;
  tagline: string | null;
  about: string | null;
  accent: string;
  logoId: string | null;
  coverId: string | null;
  services: { title: string; text: string; imageId: string | null }[];
  phone: string | null;
  whatsapp: string | null;
  email: string | null;
  address: string | null;
  mapUrl: string | null;
  hours: string | null;
  social: Record<string, string | undefined>;
  showLegal: boolean;
  contactForm: boolean;
}

export interface PageInput {
  slug: string;
  title: string;
  body: string;
  isPublished: boolean;
  position?: number;
}

const PAGE_SELECT = {
  id: true,
  slug: true,
  title: true,
  body: true,
  isPublished: true,
  position: true,
} as const;

@Injectable()
export class SiteService {
  constructor(private readonly images: ImageService) {}

  async get(tx: TenantTx) {
    const site = await tx.site.findFirst();
    if (!site) return null;
    const view: Partial<typeof site> = { ...site };
    delete view.tenantId;
    return view;
  }

  async save(tx: TenantTx, ctx: Ctx, input: SiteInput) {
    if (RESERVED_SLUGS.has(input.slug)) {
      throw new BadRequestException({ code: 'SITE_SLUG_RESERVED' });
    }
    await this.images.expectAll(
      tx,
      [input.logoId, input.coverId, ...serviceImageIds(input.services)].filter(
        (id): id is string => id !== null,
      ),
    );
    const data = {
      ...input,
      services: input.services as Prisma.InputJsonValue,
      social: input.social as Prisma.InputJsonValue,
    };
    await tx.site.upsert({
      where: { tenantId: ctx.tenantId },
      create: { tenantId: ctx.tenantId, ...data },
      update: data,
      select: { tenantId: true },
    });
    await audit(tx, ctx, 'website.site.save', 'site', ctx.tenantId, {
      slug: input.slug,
      isPublished: input.isPublished,
    });
    return this.get(tx);
  }

  pages(tx: TenantTx) {
    return tx.sitePage.findMany({
      select: PAGE_SELECT,
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
    });
  }

  async addPage(tx: TenantTx, ctx: Ctx, input: PageInput) {
    if (!(await tx.site.count())) throw new ConflictException({ code: 'SITE_MISSING' });
    await lockFor(tx, 'site_pages', ctx.tenantId);
    if ((await tx.sitePage.count()) >= MAX_PAGES) {
      throw new ConflictException({ code: 'TOO_MANY_PAGES' });
    }
    const last = await tx.sitePage.aggregate({ _max: { position: true } });
    const page = await tx.sitePage.create({
      data: {
        ...input,
        position: input.position ?? (last._max.position ?? 0) + 1,
        tenantId: ctx.tenantId,
      },
      select: PAGE_SELECT,
    });
    await audit(tx, ctx, 'website.page.create', 'site_page', page.id, { slug: page.slug });
    return page;
  }

  async updatePage(tx: TenantTx, ctx: Ctx, id: string, patch: Partial<PageInput>) {
    await this.expectPage(tx, id);
    const page = await tx.sitePage.update({ where: { id }, data: patch, select: PAGE_SELECT });
    await audit(tx, ctx, 'website.page.update', 'site_page', id, { slug: page.slug });
    return page;
  }

  async removePage(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    await this.expectPage(tx, id);
    await tx.sitePage.delete({ where: { id }, select: { id: true } });
    await audit(tx, ctx, 'website.page.delete', 'site_page', id);
  }

  private async expectPage(tx: TenantTx, id: string): Promise<void> {
    if (!(await tx.sitePage.findUnique({ where: { id }, select: { id: true } }))) {
      throw new NotFoundException({ code: 'PAGE_NOT_FOUND' });
    }
  }
}
