import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { DateOnly } from '../accounting/dates.js';
import { SessionGuard } from '../auth/session.guard.js';
import { scopeFor } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { ctxOf, inTenant, money, needAny, text, uuid } from './common.js';
import { ContractsService } from './contracts.service.js';

const Body_ = z.strictObject({
  customerId: uuid,
  branchId: uuid,
  title: text(150),
  startDate: DateOnly,
  months: z.number().int().min(1).max(120),
  billingMonths: z.union([z.literal(1), z.literal(3), z.literal(6), z.literal(12)]),
  amount: money,
  visitMonths: z.number().int().min(1).max(12),
  firstVisit: DateOnly,
  includesParts: z.boolean().optional(),
  taxCodeId: uuid,
  assigneeId: uuid.nullable().optional(),
  notes: text(2000).nullable().optional(),
  equipmentIds: z.array(uuid).min(1).max(100),
});
const EndBody = z.strictObject({ date: DateOnly });

/** Annual maintenance contracts are company-wide, like the rest of maintenance. */
@Controller('maintenance/contracts')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('maintenance')
export class ContractsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly contracts: ContractsService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return inTenant(this.prisma, req, fn);
  }

  /** Contract prices and what was collected are money: not for everyone who sees orders. */
  private view(req: AuthzRequest): void {
    needAny(req, 'maintenance.orders.view', 'maintenance.orders.manage');
    needAny(req, 'maintenance.costs.view', 'maintenance.orders.manage');
  }

  @Get('options')
  @RequirePermission('maintenance.orders.manage')
  options(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.contracts.options(tx, ctxOf(req)));
  }

  @Get()
  list(@Req() req: AuthzRequest) {
    this.view(req);
    return this.inTenant(req, (tx) => this.contracts.list(tx, ctxOf(req)));
  }

  @Get(':id')
  get(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    this.view(req);
    return this.inTenant(req, (tx) => this.contracts.get(tx, ctxOf(req), id));
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('maintenance.orders.manage')
  create(@Req() req: AuthzRequest, @Body(new ZodPipe(Body_)) b: z.infer<typeof Body_>) {
    return this.inTenant(req, (tx) => this.contracts.create(tx, ctxOf(req), b));
  }

  @Post(':id/installments/:installmentId/invoice')
  @HttpCode(201)
  @RequirePermission('maintenance.orders.manage')
  invoice(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('installmentId', new ParseUUIDPipe()) installmentId: string,
  ) {
    if (!req.access!.modules.has('sales')) {
      throw new ForbiddenException({ code: 'MODULE_DISABLED', module: 'sales' });
    }
    // The invoice is posted at once, so both permissions are needed.
    const [scope, postScope] = ['sales.invoices.create', 'sales.invoices.post'].map(
      (permission) => {
        const found = scopeFor(req.grants!, permission);
        if (found.kind === 'branches' && !found.ids.size) {
          throw new ForbiddenException({ code: 'PERMISSION_DENIED', permission });
        }
        return found;
      },
    );
    return this.inTenant(req, (tx) =>
      this.contracts.invoice(tx, ctxOf(req), scope!, postScope!, id, installmentId),
    );
  }

  @Post(':id/end')
  @HttpCode(200)
  @RequirePermission('maintenance.orders.manage')
  end(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(EndBody)) b: z.infer<typeof EndBody>,
  ) {
    return this.inTenant(req, (tx) => this.contracts.end(tx, ctxOf(req), id, b.date));
  }
}
