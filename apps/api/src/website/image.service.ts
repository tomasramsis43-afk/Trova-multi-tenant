import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { audit, lockFor, type Ctx } from './common.js';

export const MAX_IMAGE_BYTES = 300 * 1024;
export const MAX_IMAGES = 400;
const UNUSED_AFTER_MS = 24 * 60 * 60 * 1000;

export const ImageBody = z.strictObject({
  data: z
    .string()
    .min(1)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/),
});

/** The type comes from the bytes, never from what the sender says. */
export function sniffImage(b: Buffer): 'image/webp' | 'image/jpeg' | 'image/png' | null {
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png';
  }
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

export const serviceImageIds = (services: unknown): string[] =>
  (services as { imageId: string | null }[]).flatMap((s) => s.imageId ?? []);

@Injectable()
export class ImageService {
  async store(tx: TenantTx, ctx: Ctx, data: string): Promise<{ id: string }> {
    const bytes = Buffer.from(data, 'base64');
    if (bytes.length > MAX_IMAGE_BYTES) {
      throw new BadRequestException({ code: 'IMAGE_TOO_LARGE' });
    }
    const contentType = sniffImage(bytes);
    if (!contentType) throw new BadRequestException({ code: 'IMAGE_TYPE' });
    await lockFor(tx, 'site_images', ctx.tenantId);
    await this.dropUnused(tx);
    if ((await tx.siteImage.count()) >= MAX_IMAGES) {
      throw new ConflictException({ code: 'TOO_MANY_IMAGES' });
    }
    const image = await tx.siteImage.create({
      data: { tenantId: ctx.tenantId, contentType, bytes: new Uint8Array(bytes) },
      select: { id: true },
    });
    await audit(tx, ctx, 'website.image.create', 'site_image', image.id);
    return image;
  }

  async expectAll(tx: TenantTx, ids: string[]): Promise<void> {
    const wanted = [...new Set(ids)];
    if ((await tx.siteImage.count({ where: { id: { in: wanted } } })) !== wanted.length) {
      throw new BadRequestException({ code: 'IMAGE_NOT_FOUND' });
    }
  }

  async read(tx: TenantTx, id: string) {
    const image = await tx.siteImage.findUnique({
      where: { id },
      select: { contentType: true, bytes: true },
    });
    if (!image) throw new NotFoundException({ code: 'IMAGE_NOT_FOUND' });
    return image;
  }

  send(
    res: Response,
    image: { contentType: string; bytes: Uint8Array },
    cache: 'public' | 'private',
  ): void {
    res.setHeader('Content-Type', image.contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', `${cache}, max-age=31536000, immutable`);
    res.end(Buffer.from(image.bytes));
  }

  /** Uploads nothing came to use, after a day's grace for a form still being filled in. */
  private async dropUnused(tx: TenantTx): Promise<void> {
    const site = await tx.site.findFirst({
      select: { logoId: true, coverId: true, services: true },
    });
    const products = await tx.shopProductImage.findMany({ select: { imageId: true } });
    const used = [
      site?.logoId,
      site?.coverId,
      ...serviceImageIds(site?.services ?? []),
      ...products.map((p) => p.imageId),
    ].filter((id): id is string => Boolean(id));
    await tx.siteImage.deleteMany({
      where: { id: { notIn: used }, createdAt: { lt: new Date(Date.now() - UNUSED_AFTER_MS) } },
    });
  }
}
