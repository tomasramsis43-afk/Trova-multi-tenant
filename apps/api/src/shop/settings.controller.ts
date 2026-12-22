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
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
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
import { ShopSettingsService } from './settings.service.js';

const amount = z.string().regex(/^\d{1,12}(\.\d{1,6})?$/);

const SettingsBody = z.strictObject({
  isOpen: z.boolean(),
  warehouseId: uuid,
  cod: z.boolean(),
  bankTransfer: z.boolean(),
  bankDetails: text(1000).nullable(),
  minOrder: amount.nullable(),
  note: text(500).nullable(),
});

const MethodFields = {
  name: text(80),
  kind: z.enum(['delivery', 'pickup']),
  fee: amount,
  freeOver: amount.nullable(),
  note: text(300).nullable(),
  isActive: z.boolean(),
  position: z.number().int().min(0).max(1_000_000),
};
const MethodBody = z.strictObject({
  ...MethodFields,
  fee: MethodFields.fee.default('0'),
  freeOver: MethodFields.freeOver.default(null),
  note: MethodFields.note.default(null),
  isActive: MethodFields.isActive.default(true),
  position: MethodFields.position.optional(),
});
const MethodPatch = z
  .strictObject(MethodFields)
  .partial()
  .refine((b) => Object.keys(b).length > 0);

@Controller('shop')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('shop')
export class ShopSettingsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: ShopSettingsService,
  ) {}

  @Get('settings')
  @RequirePermission('shop.orders.view')
  read(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, (tx) => this.settings.read(tx, ctxOf(req).tenantId));
  }

  @Put('settings')
  @RequirePermission('shop.settings.manage')
  save(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SettingsBody)) body: z.infer<typeof SettingsBody>,
  ) {
    return inTenant(this.prisma, req, (tx) => this.settings.save(tx, ctxOf(req), body));
  }

  @Post('delivery-methods')
  @HttpCode(201)
  @RequirePermission('shop.settings.manage')
  add(@Req() req: AuthzRequest, @Body(new ZodPipe(MethodBody)) body: z.infer<typeof MethodBody>) {
    return this.named(() =>
      inTenant(this.prisma, req, (tx) => this.settings.addMethod(tx, ctxOf(req), body)),
    );
  }

  @Patch('delivery-methods/:id')
  @RequirePermission('shop.settings.manage')
  update(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(MethodPatch)) body: z.infer<typeof MethodPatch>,
  ) {
    return this.named(() =>
      inTenant(this.prisma, req, (tx) => this.settings.updateMethod(tx, ctxOf(req), id, body)),
    );
  }

  @Delete('delivery-methods/:id')
  @HttpCode(204)
  @RequirePermission('shop.settings.manage')
  async remove(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await inTenant(this.prisma, req, (tx) => this.settings.removeMethod(tx, ctxOf(req), id));
  }

  private async named<T>(write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'NAME_TAKEN' });
      throw err;
    }
  }
}
