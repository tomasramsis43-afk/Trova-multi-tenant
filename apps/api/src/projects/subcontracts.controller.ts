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
import { scopeFor } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { expectSeenProject, projectScope } from './project-link.js';
import { SubcontractService } from './subcontract.service.js';

const uuid = z.string().uuid();
const money = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/);
const qty = z.string().regex(/^\d{1,12}(\.\d{1,4})?$/);
const Target = {
  date: DateOnly,
  warehouseId: uuid,
  itemId: uuid,
  taxCodeId: uuid,
  supplierRef: z.string().trim().min(1).max(100),
};
const Lines = z
  .array(
    z.strictObject({
      id: uuid.optional(),
      description: z.string().trim().min(1).max(500),
      qty: qty.refine((q) => Number(q) > 0),
      unitPrice: money,
    }),
  )
  .min(1)
  .max(500);
const Terms = {
  title: z.string().trim().min(1).max(200),
  retentionPercent: z
    .string()
    .regex(/^(100(\.0{1,2})?|\d{1,2}(\.\d{1,2})?)$/)
    .nullable(),
  notes: z.string().trim().max(2000).nullable().optional(),
  lines: Lines,
};
const CreateBody = z.strictObject({ ...Terms, supplierId: uuid, date: DateOnly });
const UpdateBody = z.strictObject({ ...Terms, status: z.enum(['active', 'closed']) });
const ClaimBody = z.strictObject({
  ...Target,
  advance: money.optional(),
  lines: z
    .array(z.strictObject({ lineId: uuid, cumulativeQty: qty }))
    .min(1)
    .max(500),
});
const ReleaseBody = z.strictObject({ ...Target, amount: money });

/**
 * A project's subcontracts. Their figures are costs, so they take `projects.finance.view`; what
 * bills them also takes purchasing rights, kept inside the purchase branches.
 */
@Controller('projects/:id/subcontracts')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('projects')
export class SubcontractsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly subcontracts: SubcontractService,
  ) {}

  private ctx(req: AuthzRequest) {
    return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
  }

  private run<T>(req: AuthzRequest, id: string, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    if (!AuthzService.allows(req.grants!, 'projects.finance.view')) {
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        permission: 'projects.finance.view',
      });
    }
    if (!req.access!.modules.has('purchases')) {
      throw new ForbiddenException({ code: 'MODULE_DISABLED', module: 'purchases' });
    }
    const scope = projectScope(req.grants!, req.auth!.userId);
    return this.prisma.forContext(this.ctx(req), async (tx) => {
      await expectSeenProject(tx, scope, id);
      return fn(tx);
    });
  }

  /** Where the caller may write purchase invoices. */
  private purchases(req: AuthzRequest) {
    const permission = 'purchases.invoices.create';
    const scope = scopeFor(req.grants!, permission);
    if (scope.kind === 'branches' && !scope.ids.size) {
      throw new ForbiddenException({ code: 'PERMISSION_DENIED', permission });
    }
    return scope;
  }

  @Get()
  @RequirePermission('projects.projects.view')
  list(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.run(req, id, (tx) =>
      this.subcontracts.list(
        tx,
        this.ctx(req).tenantId,
        id,
        scopeFor(req.grants!, 'purchases.invoices.create'),
      ),
    );
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('projects.projects.manage')
  create(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CreateBody)) body: z.infer<typeof CreateBody>,
  ) {
    return this.run(req, id, (tx) => this.subcontracts.create(tx, this.ctx(req), id, body));
  }

  @Put(':sid')
  @RequirePermission('projects.projects.manage')
  async update(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('sid', new ParseUUIDPipe()) sid: string,
    @Body(new ZodPipe(UpdateBody)) body: z.infer<typeof UpdateBody>,
  ) {
    await this.run(req, id, (tx) => this.subcontracts.update(tx, this.ctx(req), id, sid, body));
    return { id: sid };
  }

  @Delete(':sid')
  @HttpCode(204)
  @RequirePermission('projects.projects.manage')
  remove(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('sid', new ParseUUIDPipe()) sid: string,
  ) {
    return this.run(req, id, (tx) => this.subcontracts.remove(tx, this.ctx(req), id, sid));
  }

  @Post(':sid/claims')
  @HttpCode(201)
  @RequirePermission('projects.projects.manage')
  claim(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('sid', new ParseUUIDPipe()) sid: string,
    @Body(new ZodPipe(ClaimBody)) body: z.infer<typeof ClaimBody>,
  ) {
    const scope = this.purchases(req);
    return this.run(req, id, (tx) =>
      this.subcontracts.claim(tx, this.ctx(req), scope, id, sid, body),
    );
  }

  @Post(':sid/retention/release')
  @HttpCode(201)
  @RequirePermission('projects.projects.manage')
  release(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('sid', new ParseUUIDPipe()) sid: string,
    @Body(new ZodPipe(ReleaseBody)) body: z.infer<typeof ReleaseBody>,
  ) {
    const scope = this.purchases(req);
    return this.run(req, id, (tx) =>
      this.subcontracts.release(tx, this.ctx(req), scope, id, sid, body),
    );
  }
}
