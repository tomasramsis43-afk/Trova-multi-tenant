import {
  Body,
  Controller,
  ForbiddenException,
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
import type { Prisma, TenantTx } from '@trova/db';
import { DateOnly } from '../accounting/dates.js';
import { SessionGuard } from '../auth/session.guard.js';
import { AuthzService } from '../authz/authz.service.js';
import { scopeFor } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { BillingService } from './billing.service.js';
import { projectProfit } from './profit.js';
import { expectSeenProject, projectScope } from './project-link.js';

const uuid = z.string().uuid();
const money = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/);
const qty = z.string().regex(/^\d{1,12}(\.\d{1,4})?$/);
const Target = { date: DateOnly, warehouseId: uuid, itemId: uuid, taxCodeId: uuid };
const RatesBody = z.strictObject({
  billingRate: money.nullable(),
  people: z
    .array(z.strictObject({ userId: uuid, rate: money }))
    .max(200)
    .refine((p) => new Set(p.map((x) => x.userId)).size === p.length),
});
const BillBody = z.strictObject({
  ...Target,
  milestoneIds: z.array(uuid).max(200).default([]),
  timeUntil: DateOnly.optional(),
});
const ContractBody = z.strictObject({
  retentionPercent: z
    .string()
    .regex(/^(100(\.0{1,2})?|\d{1,2}(\.\d{1,2})?)$/)
    .nullable(),
  lines: z
    .array(
      z.strictObject({
        id: uuid.optional(),
        description: z.string().trim().min(1).max(500),
        qty: qty.refine((q) => Number(q) > 0),
        unitPrice: money,
      }),
    )
    .max(500),
});
const ClaimBody = z.strictObject({
  ...Target,
  advance: money.optional(),
  lines: z
    .array(z.strictObject({ contractLineId: uuid, cumulativeQty: qty }))
    .min(1)
    .max(500),
});
const ReleaseBody = z.strictObject({ ...Target, amount: money });
const ClaimsQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
const ProfitQuery = z
  .strictObject({ from: DateOnly.optional(), to: DateOnly.optional() })
  .refine((q) => !q.from || !q.to || q.from <= q.to);

/** Billing a project: company-wide project roles; the invoice stays inside the sales branches. */
@Controller('projects')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('projects')
export class BillingController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: BillingService,
  ) {}

  private ctx(req: AuthzRequest) {
    return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
  }

  /** `fn` over the projects the caller is shown, for who may read their money. */
  private money<T>(
    req: AuthzRequest,
    fn: (tx: TenantTx, scope: Prisma.ProjectWhereInput) => Promise<T>,
  ): Promise<T> {
    if (!AuthzService.allows(req.grants!, 'projects.finance.view')) {
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        permission: 'projects.finance.view',
      });
    }
    const scope = projectScope(req.grants!, req.auth!.userId);
    return this.prisma.forContext(this.ctx(req), (tx) => fn(tx, scope));
  }

  /** `fn` on a project the caller is shown, for who may read its money. */
  private run<T>(req: AuthzRequest, id: string, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.money(req, async (tx, scope) => {
      await expectSeenProject(tx, scope, id);
      return fn(tx);
    });
  }

  /** Where the caller may write sales invoices. */
  private sales(req: AuthzRequest) {
    const permission = 'sales.invoices.create';
    if (!req.access!.modules.has('sales')) {
      throw new ForbiddenException({ code: 'MODULE_DISABLED', module: 'sales' });
    }
    const scope = scopeFor(req.grants!, permission);
    if (scope.kind === 'branches' && !scope.ids.size) {
      throw new ForbiddenException({ code: 'PERMISSION_DENIED', permission });
    }
    return scope;
  }

  // `claims` and `profit` are matched here, before `projects/:id` of the projects controller.

  @Get('claims')
  @RequirePermission('projects.projects.view')
  claims(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ClaimsQuery)) q: z.infer<typeof ClaimsQuery>,
  ) {
    return this.money(req, (tx, scope) => this.billing.claims(tx, scope, q));
  }

  @Get('profit')
  @RequirePermission('projects.projects.view')
  profit(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ProfitQuery)) q: z.infer<typeof ProfitQuery>,
  ) {
    return this.money(req, (tx, scope) => projectProfit(tx, scope, q));
  }

  @Get(':id/billing')
  @RequirePermission('projects.projects.view')
  overview(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.run(req, id, (tx) =>
      this.billing.overview(
        tx,
        this.ctx(req).tenantId,
        id,
        scopeFor(req.grants!, 'sales.invoices.create'),
      ),
    );
  }

  @Put(':id/billing/rates')
  @RequirePermission('projects.projects.manage')
  async rates(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(RatesBody)) body: z.infer<typeof RatesBody>,
  ) {
    await this.run(req, id, (tx) => this.billing.setRates(tx, this.ctx(req), id, body));
    return { id };
  }

  @Post(':id/billing/invoice')
  @HttpCode(201)
  @RequirePermission('projects.projects.manage')
  bill(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(BillBody)) body: z.infer<typeof BillBody>,
  ) {
    const scope = this.sales(req);
    return this.run(req, id, (tx) => this.billing.bill(tx, this.ctx(req), scope, id, body));
  }

  @Put(':id/contract')
  @RequirePermission('projects.projects.manage')
  async contract(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ContractBody)) body: z.infer<typeof ContractBody>,
  ) {
    await this.run(req, id, (tx) => this.billing.setContract(tx, this.ctx(req), id, body));
    return { id };
  }

  @Post(':id/claims')
  @HttpCode(201)
  @RequirePermission('projects.projects.manage')
  claim(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ClaimBody)) body: z.infer<typeof ClaimBody>,
  ) {
    const scope = this.sales(req);
    return this.run(req, id, (tx) => this.billing.claim(tx, this.ctx(req), scope, id, body));
  }

  @Post(':id/retention/release')
  @HttpCode(201)
  @RequirePermission('projects.projects.manage')
  release(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ReleaseBody)) body: z.infer<typeof ReleaseBody>,
  ) {
    const scope = this.sales(req);
    return this.run(req, id, (tx) => this.billing.release(tx, this.ctx(req), scope, id, body));
  }
}
