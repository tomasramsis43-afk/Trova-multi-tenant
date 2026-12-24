import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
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
import { ctxOf, inTenant, isDuplicate, text, uuid } from '../website/common.js';
import { ImageBody, ImageService } from '../website/image.service.js';
import { ProductsService } from './products.service.js';

const position = z.number().int().min(0).max(1_000_000);
const CategoryBody = z.strictObject({ name: text(80), position: position.optional() });
const CategoryPatch = z
  .strictObject({ name: text(80), position })
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const ProductsQuery = z.strictObject({
  q: z.string().trim().max(100).optional(),
  categoryId: uuid.optional(),
  published: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
const ItemsQuery = z.strictObject({ q: z.string().trim().max(100).optional() });
const AddBody = z.strictObject({ itemIds: z.array(uuid).min(1).max(100) });
const ProductPatch = z
  .strictObject({
    title: text(200).nullable(),
    description: text(5000).nullable(),
    categoryId: uuid.nullable(),
    isPublished: z.boolean(),
    isFeatured: z.boolean(),
    madeToOrder: z.boolean(),
    position,
    parentId: uuid.nullable(),
    variantLabel: text(80).nullable(),
    imageIds: z
      .array(uuid)
      .max(6)
      .refine((ids) => new Set(ids).size === ids.length),
  })
  .partial()
  .refine((b) => Object.keys(b).length > 0);

@Controller('shop')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('shop')
export class ProductsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly products: ProductsService,
    private readonly images: ImageService,
  ) {}

  @Get('categories')
  @RequirePermission('shop.orders.view')
  categories(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, (tx) => this.products.categories(tx));
  }

  @Post('categories')
  @HttpCode(201)
  @RequirePermission('shop.products.manage')
  addCategory(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(CategoryBody)) body: z.infer<typeof CategoryBody>,
  ) {
    return this.named(() =>
      inTenant(this.prisma, req, (tx) => this.products.addCategory(tx, ctxOf(req), body)),
    );
  }

  @Patch('categories/:id')
  @RequirePermission('shop.products.manage')
  updateCategory(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CategoryPatch)) body: z.infer<typeof CategoryPatch>,
  ) {
    return this.named(() =>
      inTenant(this.prisma, req, (tx) => this.products.updateCategory(tx, ctxOf(req), id, body)),
    );
  }

  @Delete('categories/:id')
  @HttpCode(204)
  @RequirePermission('shop.products.manage')
  async removeCategory(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await inTenant(this.prisma, req, (tx) => this.products.removeCategory(tx, ctxOf(req), id));
  }

  @Get('products')
  @RequirePermission('shop.orders.view')
  list(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ProductsQuery)) q: z.infer<typeof ProductsQuery>,
  ) {
    return inTenant(this.prisma, req, (tx) => this.products.list(tx, ctxOf(req).tenantId, q));
  }

  @Get('items')
  @RequirePermission('shop.products.manage')
  items(@Req() req: AuthzRequest, @Query(new ZodPipe(ItemsQuery)) q: z.infer<typeof ItemsQuery>) {
    return inTenant(this.prisma, req, (tx) =>
      this.products.candidates(tx, ctxOf(req).tenantId, q.q),
    );
  }

  @Post('products')
  @HttpCode(201)
  @RequirePermission('shop.products.manage')
  add(@Req() req: AuthzRequest, @Body(new ZodPipe(AddBody)) body: z.infer<typeof AddBody>) {
    return inTenant(this.prisma, req, (tx) => this.products.add(tx, ctxOf(req), body.itemIds));
  }

  @Patch('products/:id')
  @RequirePermission('shop.products.manage')
  update(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ProductPatch)) body: z.infer<typeof ProductPatch>,
  ) {
    return inTenant(this.prisma, req, (tx) => this.products.update(tx, ctxOf(req), id, body));
  }

  @Delete('products/:id')
  @HttpCode(204)
  @RequirePermission('shop.products.manage')
  async remove(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await inTenant(this.prisma, req, (tx) => this.products.remove(tx, ctxOf(req), id));
  }

  @Post('images')
  @HttpCode(201)
  @RequirePermission('shop.products.manage')
  upload(@Req() req: AuthzRequest, @Body(new ZodPipe(ImageBody)) b: z.infer<typeof ImageBody>) {
    return inTenant(this.prisma, req, (tx) => this.images.store(tx, ctxOf(req), b.data));
  }

  @Get('images/:id')
  @RequirePermission('shop.orders.view')
  async image(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res() res: Response,
  ): Promise<void> {
    const image = await inTenant(this.prisma, req, (tx) => this.images.read(tx, id));
    this.images.send(res, image, 'private');
  }

  private async named<T>(write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'CATEGORY_NAME_TAKEN' });
      throw err;
    }
  }
}
