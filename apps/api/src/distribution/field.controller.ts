import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { SessionGuard } from '../auth/session.guard.js';
import {
  PermissionGuard,
  RequireAnyPermission,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { ctxOf, inTenant, text, uuid } from './common.js';
import { FieldService } from './field.service.js';

const MonthQuery = z.strictObject({
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional(),
});
const AreaBody = z.strictObject({ name: text(120) });
const CustomersBody = z.strictObject({ customerIds: z.array(uuid).max(2000) });
const TargetBody = z.strictObject({
  visits: z.number().int().min(1).max(100_000).nullable(),
  items: z
    .array(
      z.strictObject({
        itemId: uuid,
        qty: z
          .string()
          .regex(/^\d{1,12}(\.\d{1,4})?$/)
          .refine((v) => /[1-9]/.test(v)),
      }),
    )
    .max(100),
});
const AssetBody = z.strictObject({
  code: text(40),
  kind: z.enum(['fridge', 'stand', 'other']),
  description: text(200).optional(),
  serial: text(80).optional(),
});
const MoveBody = z.strictObject({
  customerId: uuid.nullable(),
  note: text(300).optional(),
  retire: z.boolean().optional(),
});

@Controller('distribution')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('distribution')
export class FieldController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly field: FieldService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return inTenant(this.prisma, req, fn);
  }

  @Get('coverage')
  @RequireAnyPermission('distribution.setup.manage', 'distribution.visits.view')
  coverage(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(MonthQuery)) q: z.infer<typeof MonthQuery>,
  ) {
    return this.inTenant(req, async (tx) =>
      this.field.coverage(tx, await this.field.month(tx, ctxOf(req).tenantId, q.month)),
    );
  }

  @Post('areas')
  @HttpCode(201)
  @RequirePermission('distribution.setup.manage')
  createArea(@Req() req: AuthzRequest, @Body(new ZodPipe(AreaBody)) b: z.infer<typeof AreaBody>) {
    return this.inTenant(req, (tx) => this.field.createArea(tx, ctxOf(req), b.name));
  }

  @Delete('areas/:id')
  @RequirePermission('distribution.setup.manage')
  async removeArea(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.inTenant(req, (tx) => this.field.removeArea(tx, ctxOf(req), id));
    return { ok: true };
  }

  @Get('areas/:id/customers')
  @RequireAnyPermission('distribution.setup.manage', 'distribution.visits.view')
  areaCustomers(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.field.areaCustomers(tx, id));
  }

  @Put('areas/:id/customers')
  @RequirePermission('distribution.setup.manage')
  async setAreaCustomers(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CustomersBody)) b: z.infer<typeof CustomersBody>,
  ) {
    await this.inTenant(req, (tx) =>
      this.field.setAreaCustomers(tx, ctxOf(req), id, b.customerIds),
    );
    return { ok: true };
  }

  @Get('targets')
  @RequireAnyPermission('distribution.setup.manage', 'distribution.visits.view')
  targets(@Req() req: AuthzRequest, @Query(new ZodPipe(MonthQuery)) q: z.infer<typeof MonthQuery>) {
    return this.inTenant(req, async (tx) =>
      this.field.targets(tx, await this.field.month(tx, ctxOf(req).tenantId, q.month)),
    );
  }

  @Put('reps/:id/target')
  @RequirePermission('distribution.setup.manage')
  async setTarget(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(TargetBody)) b: z.infer<typeof TargetBody>,
  ) {
    await this.inTenant(req, (tx) => this.field.setTarget(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Get('assets')
  @RequireAnyPermission('distribution.setup.manage', 'distribution.visits.view')
  assets(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.field.assets(tx));
  }

  @Post('assets')
  @HttpCode(201)
  @RequirePermission('distribution.setup.manage')
  createAsset(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(AssetBody)) b: z.infer<typeof AssetBody>,
  ) {
    return this.inTenant(req, (tx) => this.field.createAsset(tx, ctxOf(req), b));
  }

  @Post('assets/:id/move')
  @HttpCode(200)
  @RequirePermission('distribution.setup.manage')
  async moveAsset(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(MoveBody)) b: z.infer<typeof MoveBody>,
  ) {
    await this.inTenant(req, (tx) => this.field.moveAsset(tx, ctxOf(req), id, b));
    return { ok: true };
  }
}
