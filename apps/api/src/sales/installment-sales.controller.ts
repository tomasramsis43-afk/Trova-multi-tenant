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
import { BranchScoped, branchScope, scopeFor, type BranchScope } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { InstallmentSalesService } from './installment-sales.service.js';

const money = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/);
const text = z.string().trim().min(1).max(160).nullable().default(null);

const PlanBody = z.strictObject({
  requestId: z.string().uuid(),
  invoiceId: z.string().uuid(),
  downPayment: money.default('0'),
  accountId: z.string().uuid().optional(),
  count: z.number().int().min(1).max(600),
  frequencyMonths: z.number().int().min(1).max(12),
  firstDue: DateOnly.optional(),
  guarantorName: text,
  guarantorPhone: z.string().trim().min(1).max(30).nullable().default(null),
  guarantorIdNo: z.string().trim().min(1).max(30).nullable().default(null),
  notes: z.string().trim().min(1).max(500).nullable().default(null),
});
const CollectBody = z.strictObject({
  requestId: z.string().uuid(),
  accountId: z.string().uuid(),
  amount: money,
  date: DateOnly.optional(),
});
const DueQuery = z.strictObject({ days: z.coerce.number().int().min(0).max(90).default(7) });

/** Where both of two permissions hold. */
function both(a: BranchScope, b: BranchScope): BranchScope {
  if (a.kind === 'company') return b;
  if (b.kind === 'company') return a;
  return { kind: 'branches', ids: new Set([...a.ids].filter((id) => b.ids.has(id))) };
}

@Controller('sales/installment-sales')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('sales')
export class InstallmentSalesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly plans: InstallmentSalesService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  private ctx(req: AuthzRequest) {
    return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
  }

  @Get()
  @RequirePermission('sales.invoices.view')
  @BranchScoped()
  list(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    return this.inTenant(req, (tx) => this.plans.list(tx, scope));
  }

  @Get('due')
  @RequirePermission('sales.invoices.view')
  @BranchScoped()
  due(@Req() req: AuthzRequest, @Query(new ZodPipe(DueQuery)) q: z.infer<typeof DueQuery>) {
    const scope = branchScope(req);
    return this.inTenant(req, (tx) => this.plans.due(tx, this.ctx(req), scope, q.days));
  }

  @Get(':id')
  @RequirePermission('sales.invoices.view')
  @BranchScoped()
  get(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    return this.inTenant(req, (tx) => this.plans.get(tx, scope, id));
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('sales.invoices.post')
  @BranchScoped()
  create(@Req() req: AuthzRequest, @Body(new ZodPipe(PlanBody)) body: z.infer<typeof PlanBody>) {
    const post = both(scopeFor(req.grants!, 'sales.invoices.create'), branchScope(req));
    if (post.kind === 'branches' && !post.ids.size) {
      throw new ForbiddenException({ code: 'FORBIDDEN' });
    }
    const receive = scopeFor(req.grants!, 'sales.receipts.create');
    return this.inTenant(req, (tx) => this.plans.create(tx, this.ctx(req), post, receive, body));
  }

  @Post(':id/collect')
  @HttpCode(201)
  @RequirePermission('sales.receipts.create')
  @BranchScoped()
  collect(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CollectBody)) body: z.infer<typeof CollectBody>,
  ) {
    const scope = branchScope(req);
    return this.inTenant(req, (tx) => this.plans.collect(tx, this.ctx(req), scope, id, body));
  }
}
