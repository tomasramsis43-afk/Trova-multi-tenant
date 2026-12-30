import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { DateOnly } from '../accounting/dates.js';
import { SessionGuard } from '../auth/session.guard.js';
import { BranchScoped, branchScope, type BranchScope } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { ctxOf, inTenant, text, type Ctx } from '../restaurant/common.js';
import { DispenseService } from './dispense.service.js';
import { RxFields } from './rx.js';
import { PrescriptionsService } from './prescriptions.service.js';

const uuid = z.string().uuid();
const amount = z.string().regex(/^\d{1,12}(\.\d{1,6})?$/);
const qty = z
  .string()
  .regex(/^\d{1,9}(\.\d{1,4})?$/)
  .refine((v) => Number(v) > 0);
const ListQuery = z.strictObject({
  from: DateOnly,
  to: DateOnly,
  state: z.enum(['open', 'done', 'all']).default('open'),
  q: text(100).optional(),
});
const DetailQuery = z.strictObject({ warehouseId: uuid.optional() });
const SearchQuery = z.strictObject({ warehouseId: uuid, q: text(100) });
const Fields = {
  warehouseId: uuid,
  insured: z.boolean(),
  lines: z
    .array(z.strictObject({ lineId: uuid, itemId: uuid, qty, allergyAck: z.boolean().optional() }))
    .min(1)
    .max(40),
};
const QuoteBody = z.strictObject(Fields);
const SellBody = z.strictObject({
  ...Fields,
  requestId: uuid,
  accountId: uuid.optional(),
  rx: RxFields.optional(),
  total: amount,
  patientShare: amount,
  picked: z
    .array(
      z.strictObject({
        itemId: uuid,
        qty: z.string().regex(/^\d{1,12}(\.\d{1,4})?$/),
        lotCode: z.string().max(100).optional(),
      }),
    )
    .max(500),
  approvalNo: text(60).optional(),
});

/** Dispensing the clinic's prescriptions: both apps have to be on. */
@Controller('pharmacy/prescriptions')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('pharmacy')
export class PrescriptionsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly prescriptions: PrescriptionsService,
    private readonly dispense: DispenseService,
  ) {}

  private run<T>(
    req: AuthzRequest,
    fn: (tx: TenantTx, ctx: Ctx, scope: BranchScope) => Promise<T>,
  ): Promise<T> {
    if (!req.access!.modules.has('clinic')) {
      throw new ForbiddenException({ code: 'MODULE_DISABLED', module: 'clinic' });
    }
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => fn(tx, ctxOf(req), scope));
  }

  @Get()
  @RequirePermission('pharmacy.prescriptions.dispense')
  @BranchScoped()
  list(@Req() req: AuthzRequest, @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    return this.run(req, (tx, ctx, scope) => this.prescriptions.list(tx, ctx, scope, q));
  }

  /** For a line written as free text: whatever the warehouse can sell. */
  @Get('items')
  @RequirePermission('pharmacy.prescriptions.dispense')
  @BranchScoped()
  items(@Req() req: AuthzRequest, @Query(new ZodPipe(SearchQuery)) q: z.infer<typeof SearchQuery>) {
    return this.run(req, (tx, _ctx, scope) => this.dispense.search(tx, scope, q.warehouseId, q.q));
  }

  @Get(':visitId')
  @RequirePermission('pharmacy.prescriptions.dispense')
  @BranchScoped()
  detail(
    @Req() req: AuthzRequest,
    @Param('visitId', new ParseUUIDPipe()) id: string,
    @Query(new ZodPipe(DetailQuery)) q: z.infer<typeof DetailQuery>,
  ) {
    return this.run(req, (tx, ctx, scope) =>
      this.prescriptions.detail(tx, ctx, scope, id, q.warehouseId),
    );
  }

  @Post(':visitId/quote')
  @HttpCode(200)
  @RequirePermission('pharmacy.prescriptions.dispense')
  @BranchScoped()
  quote(
    @Req() req: AuthzRequest,
    @Param('visitId', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(QuoteBody)) body: z.infer<typeof QuoteBody>,
  ) {
    return this.run(req, (tx, ctx, scope) => this.prescriptions.quote(tx, ctx, scope, id, body));
  }

  @Post(':visitId/dispense')
  @HttpCode(201)
  @RequirePermission('pharmacy.prescriptions.dispense')
  @BranchScoped()
  sell(
    @Req() req: AuthzRequest,
    @Param('visitId', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(SellBody)) body: z.infer<typeof SellBody>,
  ) {
    return this.run(req, (tx, ctx, scope) => this.prescriptions.sell(tx, ctx, scope, id, body));
  }
}
