import {
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { DateOnly, fmt, toDate } from '../accounting/dates.js';
import { SessionGuard } from '../auth/session.guard.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { FixedAssetsService } from './fixed-assets.service.js';

const money = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/);
const code = z
  .string()
  .trim()
  .regex(/^[0-9A-Za-z._-]{1,40}$/);
const name = z.string().trim().min(1).max(200);
const life = z.number().int().min(1).max(1200);

const CategoryBody = z.strictObject({
  code,
  nameAr: name,
  nameEn: name,
  method: z.enum(['straight_line', 'declining_balance']),
  usefulLifeMonths: life,
  assetAccountId: z.string().uuid(),
  accumulatedAccountId: z.string().uuid(),
  expenseAccountId: z.string().uuid(),
});
export const AssetBody = z.strictObject({
  categoryId: z.string().uuid(),
  branchId: z.string().uuid(),
  code,
  name,
  acquisitionDate: DateOnly,
  cost: money,
  salvageValue: money.default('0'),
  usefulLifeMonths: life.optional(),
  sourceAccountId: z.string().uuid().optional(),
  vatAmount: money.default('0'),
  openingAccumulated: money.default('0'),
  openingMonths: z.number().int().min(0).max(1200).default(0),
  depreciationStart: DateOnly.optional(),
});
const RunBody = z.strictObject({ month: z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/) });
const DisposeBody = z.strictObject({
  date: DateOnly,
  proceeds: money.default('0'),
  vatAmount: money.default('0'),
  proceedsAccountId: z.string().uuid().optional(),
  gainLossAccountId: z.string().uuid(),
  reason: z.string().trim().min(1).max(500),
});
const ListQuery = z.strictObject({
  status: z.enum(['active', 'disposed']).optional(),
  limit: z.coerce.number().int().min(1).max(5000).default(50),
});

@Controller('fixed-assets')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('fixed_assets')
export class FixedAssetsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly assets: FixedAssetsService,
  ) {}

  private ctx(req: AuthzRequest) {
    return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
  }

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext(this.ctx(req), fn);
  }

  @Get('categories')
  @RequirePermission('fixed_assets.assets.view')
  categories(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) =>
      tx.assetCategory.findMany({ orderBy: { code: 'asc' }, omit: { tenantId: true } }),
    );
  }

  @Post('categories')
  @HttpCode(201)
  @RequirePermission('fixed_assets.assets.manage')
  createCategory(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(CategoryBody)) body: z.infer<typeof CategoryBody>,
  ) {
    return this.inTenant(req, async (tx) => {
      await this.assets.checkAccount(tx, body.assetAccountId, ['asset']);
      await this.assets.checkAccount(tx, body.accumulatedAccountId, ['asset']);
      await this.assets.checkAccount(tx, body.expenseAccountId, ['expense']);
      if (await tx.assetCategory.findFirst({ where: { code: body.code }, select: { id: true } })) {
        throw new ConflictException({ code: 'CATEGORY_CODE_TAKEN' });
      }
      return tx.assetCategory.create({
        data: { ...body, tenantId: req.auth!.tenantId! },
        select: { id: true },
      });
    });
  }

  @Get('assets')
  @RequirePermission('fixed_assets.assets.view')
  async list(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>,
  ) {
    const rows = await this.inTenant(req, (tx) =>
      tx.asset.findMany({
        where: q.status ? { status: q.status } : {},
        orderBy: { code: 'asc' },
        take: q.limit,
        omit: { tenantId: true },
      }),
    );
    return rows.map((r) => this.view(r));
  }

  @Get('assets/:id')
  @RequirePermission('fixed_assets.assets.view')
  async one(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, async (tx) => {
      const asset = await tx.asset.findUnique({ where: { id }, omit: { tenantId: true } });
      if (!asset) throw new NotFoundException({ code: 'ASSET_NOT_FOUND' });
      const lines = await tx.depreciationLine.findMany({
        where: { assetId: id },
        orderBy: { month: 'asc' },
      });
      return {
        ...this.view(asset),
        depreciation: lines.map((l) => ({
          month: fmt(l.month).slice(0, 7),
          amount: l.amount.toFixed(),
        })),
      };
    });
  }

  @Post('assets')
  @HttpCode(201)
  @RequirePermission('fixed_assets.assets.manage')
  create(@Req() req: AuthzRequest, @Body(new ZodPipe(AssetBody)) body: z.infer<typeof AssetBody>) {
    return this.inTenant(req, (tx) =>
      this.assets.createAsset(tx, this.ctx(req), {
        ...body,
        acquisitionDate: toDate(body.acquisitionDate),
        depreciationStart: body.depreciationStart ? toDate(body.depreciationStart) : undefined,
      }),
    );
  }

  @Post('depreciation')
  @HttpCode(200)
  @RequirePermission('fixed_assets.depreciation.run')
  run(@Req() req: AuthzRequest, @Body(new ZodPipe(RunBody)) body: z.infer<typeof RunBody>) {
    // Two queries per asset: a register of a few hundred passes Prisma's five seconds.
    return this.prisma.forContext(
      this.ctx(req),
      (tx) => this.assets.depreciate(tx, this.ctx(req), toDate(`${body.month}-01`)),
      { timeout: 60_000 },
    );
  }

  @Post('assets/:id/dispose')
  @HttpCode(200)
  @RequirePermission('fixed_assets.assets.dispose')
  dispose(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(DisposeBody)) body: z.infer<typeof DisposeBody>,
  ) {
    return this.inTenant(req, (tx) =>
      this.assets.dispose(tx, this.ctx(req), id, { ...body, date: toDate(body.date) }),
    );
  }

  private view<
    T extends {
      acquisitionDate: Date;
      depreciationStart: Date;
      cost: { toFixed(): string };
      salvageValue: { toFixed(): string };
      accumulated: { toFixed(): string };
    },
  >(r: T) {
    return {
      ...r,
      acquisitionDate: fmt(r.acquisitionDate),
      depreciationStart: fmt(r.depreciationStart),
      cost: r.cost.toFixed(),
      salvageValue: r.salvageValue.toFixed(),
      accumulated: r.accumulated.toFixed(),
    };
  }
}
