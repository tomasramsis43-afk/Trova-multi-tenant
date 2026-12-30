import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { DateOnly } from '../accounting/dates.js';
import { SessionGuard } from '../auth/session.guard.js';
import { AuthzService } from '../authz/authz.service.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { ChangeOrdersService } from './change-orders.service.js';
import { EstimatesService } from './estimates.service.js';
import { LineBudgetsService } from './line-budgets.service.js';
import { expectSeenProject, projectScope } from './project-link.js';

const uuid = z.string().uuid();
const text = (max: number) => z.string().trim().min(1).max(max);
const price = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/);
const qty = z.string().regex(/^\d{1,12}(\.\d{1,4})?$/);
const code = z
  .string()
  .trim()
  .regex(/^[0-9A-Za-z.-]{1,20}$/);

const ChangeBody = z.strictObject({
  date: DateOnly,
  title: text(200),
  reference: text(100).nullable().optional(),
  lines: z
    .array(
      z.strictObject({
        contractLineId: uuid.optional(),
        description: text(500).optional(),
        qty,
        unitPrice: price.optional(),
      }),
    )
    .min(1)
    .max(500),
});
const EstimateBody = z.strictObject({
  customerId: uuid,
  title: text(200),
  date: DateOnly,
  validUntil: DateOnly.nullable().optional(),
  notes: text(4000).nullable().optional(),
  lines: z
    .array(
      z.strictObject({
        // With its unit it becomes a contract description, which holds 500.
        description: text(460),
        unit: text(30).nullable().optional(),
        qty: qty.refine((q) => Number(q) > 0),
        unitCost: price,
        unitPrice: price.refine((p) => Number(p) > 0),
      }),
    )
    .min(1)
    .max(500),
});
const ConvertBody = z.strictObject({
  name: text(200).optional(),
  code: code.optional(),
  startDate: DateOnly.nullable().optional(),
  retentionPercent: z
    .string()
    .regex(/^(100(\.0{1,2})?|\d{1,2}(\.\d{1,2})?)$/)
    .nullable()
    .optional(),
});
const UnitCostBody = z.strictObject({ unitCost: price.nullable() });
const CostBody = z.strictObject({ journalLineId: uuid, contractLineId: uuid });
const AllocateBody = CostBody.extend({ amount: price.optional() });
const StatusBody = z.strictObject({ status: z.enum(['open', 'rejected']) });

function expectFinance(req: AuthzRequest): void {
  if (!AuthzService.allows(req.grants!, 'projects.finance.view')) {
    throw new ForbiddenException({
      code: 'PERMISSION_DENIED',
      permission: 'projects.finance.view',
    });
  }
}

const ctxOf = (req: AuthzRequest) => ({
  tenantId: req.auth!.tenantId!,
  userId: req.auth!.userId,
});

/** Change orders on a project's contract. They move money, so they take `projects.finance.view`. */
@Controller('projects/:id/changes')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('projects')
export class ChangeOrdersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly changes: ChangeOrdersService,
  ) {}

  private run<T>(req: AuthzRequest, id: string, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    expectFinance(req);
    const scope = projectScope(req.grants!, req.auth!.userId);
    return this.prisma.forContext(ctxOf(req), async (tx) => {
      await expectSeenProject(tx, scope, id);
      return fn(tx);
    });
  }

  @Get()
  @RequirePermission('projects.projects.view')
  list(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.run(req, id, (tx) => this.changes.list(tx, ctxOf(req).tenantId, id));
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('projects.projects.manage')
  create(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ChangeBody)) body: z.infer<typeof ChangeBody>,
  ) {
    return this.run(req, id, (tx) => this.changes.create(tx, ctxOf(req), id, body));
  }

  @Put(':cid')
  @RequirePermission('projects.projects.manage')
  async update(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('cid', new ParseUUIDPipe()) cid: string,
    @Body(new ZodPipe(ChangeBody)) body: z.infer<typeof ChangeBody>,
  ) {
    await this.run(req, id, (tx) => this.changes.update(tx, ctxOf(req), id, cid, body));
    return { id: cid };
  }

  @Delete(':cid')
  @HttpCode(200)
  @RequirePermission('projects.projects.manage')
  async remove(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('cid', new ParseUUIDPipe()) cid: string,
  ) {
    await this.run(req, id, (tx) => this.changes.remove(tx, ctxOf(req), id, cid));
    return { id: cid };
  }

  @Post(':cid/approve')
  @HttpCode(200)
  @RequirePermission('projects.projects.manage')
  async approve(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('cid', new ParseUUIDPipe()) cid: string,
  ) {
    await this.run(req, id, (tx) => this.changes.approve(tx, ctxOf(req), id, cid));
    return { id: cid };
  }
}

/** The budget of each contract item against what was spent on it. */
@Controller('projects/:id/budget')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('projects')
export class LineBudgetsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly budgets: LineBudgetsService,
  ) {}

  private run<T>(req: AuthzRequest, id: string, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    expectFinance(req);
    const scope = projectScope(req.grants!, req.auth!.userId);
    return this.prisma.forContext(ctxOf(req), async (tx) => {
      await expectSeenProject(tx, scope, id);
      return fn(tx);
    });
  }

  @Get()
  @RequirePermission('projects.projects.view')
  overview(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.run(req, id, (tx) => this.budgets.overview(tx, ctxOf(req).tenantId, id));
  }

  @Put('lines/:lid')
  @RequirePermission('projects.projects.manage')
  async unitCost(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('lid', new ParseUUIDPipe()) lid: string,
    @Body(new ZodPipe(UnitCostBody)) body: z.infer<typeof UnitCostBody>,
  ) {
    await this.run(req, id, (tx) =>
      this.budgets.setUnitCost(tx, ctxOf(req), id, lid, body.unitCost),
    );
    return { id: lid };
  }

  @Post('costs')
  @HttpCode(200)
  @RequirePermission('projects.projects.manage')
  async allocate(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(AllocateBody)) body: z.infer<typeof AllocateBody>,
  ) {
    await this.run(req, id, (tx) => this.budgets.allocate(tx, ctxOf(req), id, body));
    return { id };
  }

  @Post('costs/remove')
  @HttpCode(200)
  @RequirePermission('projects.projects.manage')
  async unallocate(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CostBody)) body: z.infer<typeof CostBody>,
  ) {
    await this.run(req, id, (tx) => this.budgets.unallocate(tx, ctxOf(req), id, body));
    return { id };
  }
}

/** Estimates come before any project, so they take sight of every project and its money. */
@Controller('projects/estimates')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('projects')
export class EstimatesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly estimates: EstimatesService,
  ) {}

  private run<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    expectFinance(req);
    if (!AuthzService.allows(req.grants!, 'projects.projects.view_all')) {
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        permission: 'projects.projects.view_all',
      });
    }
    return this.prisma.forContext(ctxOf(req), fn);
  }

  @Get()
  @RequirePermission('projects.projects.view')
  list(@Req() req: AuthzRequest) {
    return this.run(req, (tx) => this.estimates.list(tx, ctxOf(req).tenantId));
  }

  @Get(':eid')
  @RequirePermission('projects.projects.view')
  get(@Req() req: AuthzRequest, @Param('eid', new ParseUUIDPipe()) eid: string) {
    return this.run(req, (tx) => this.estimates.get(tx, ctxOf(req).tenantId, eid));
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('projects.projects.manage')
  create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(EstimateBody)) body: z.infer<typeof EstimateBody>,
  ) {
    return this.run(req, (tx) => this.estimates.create(tx, ctxOf(req), body));
  }

  @Put(':eid')
  @RequirePermission('projects.projects.manage')
  async update(
    @Req() req: AuthzRequest,
    @Param('eid', new ParseUUIDPipe()) eid: string,
    @Body(new ZodPipe(EstimateBody)) body: z.infer<typeof EstimateBody>,
  ) {
    await this.run(req, (tx) => this.estimates.update(tx, ctxOf(req), eid, body));
    return { id: eid };
  }

  @Delete(':eid')
  @HttpCode(200)
  @RequirePermission('projects.projects.manage')
  async remove(@Req() req: AuthzRequest, @Param('eid', new ParseUUIDPipe()) eid: string) {
    await this.run(req, (tx) => this.estimates.remove(tx, ctxOf(req), eid));
    return { id: eid };
  }

  @Post(':eid/status')
  @HttpCode(200)
  @RequirePermission('projects.projects.manage')
  async status(
    @Req() req: AuthzRequest,
    @Param('eid', new ParseUUIDPipe()) eid: string,
    @Body(new ZodPipe(StatusBody)) body: z.infer<typeof StatusBody>,
  ) {
    await this.run(req, (tx) => this.estimates.setStatus(tx, ctxOf(req), eid, body.status));
    return { id: eid };
  }

  @Post(':eid/convert')
  @HttpCode(200)
  @RequirePermission('projects.projects.manage')
  convert(
    @Req() req: AuthzRequest,
    @Param('eid', new ParseUUIDPipe()) eid: string,
    @Body(new ZodPipe(ConvertBody)) body: z.infer<typeof ConvertBody>,
  ) {
    return this.run(req, (tx) => this.estimates.convert(tx, ctxOf(req), eid, body));
  }
}
