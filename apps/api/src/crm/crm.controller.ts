import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { Prisma, TenantTx } from '@trova/db';
import { DateOnly, fmt } from '../accounting/dates.js';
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
import { CustomerBody } from '../sales/sales-master.controller.js';
import { CrmService, MAX_STAGES } from './crm.service.js';
import { expectSeen, leadScope } from './scope.js';
import { winRate } from './win-rate.js';
import { loginName } from '../auth/staff.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const uuid = z.string().uuid();

const StageBody = z.strictObject({ name: text(60) });
const OrderBody = z.strictObject({ ids: z.array(uuid).min(1).max(MAX_STAGES) });
const RemoveQuery = z.strictObject({ moveTo: uuid.optional() });

export const LeadFields = {
  title: text(200),
  contactName: text(200).nullable(),
  phone: text(40).nullable(),
  email: z.email().max(254).nullable(),
  source: z
    .enum(['website', 'referral', 'phone', 'social', 'visit', 'exhibition', 'other'])
    .nullable(),
  expectedValue: z
    .string()
    .regex(/^\d{1,14}(\.\d{1,6})?$/)
    .nullable(),
  expectedClose: DateOnly.nullable(),
  notes: text(4000).nullable(),
};
const LeadBody = z.strictObject({
  title: LeadFields.title,
  contactName: LeadFields.contactName.default(null),
  phone: LeadFields.phone.default(null),
  email: LeadFields.email.default(null),
  source: LeadFields.source.default(null),
  expectedValue: LeadFields.expectedValue.default(null),
  expectedClose: LeadFields.expectedClose.default(null),
  notes: LeadFields.notes.default(null),
  stageId: uuid.optional(),
  /** Left out: whoever creates it. Null: nobody yet. */
  ownerId: uuid.nullable().optional(),
  customerId: uuid.optional(),
});
const LeadPatch = z
  .strictObject({ ...LeadFields, stageId: uuid, ownerId: uuid.nullable() })
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const LeadsQuery = z.strictObject({
  status: z.enum(['open', 'won', 'lost']).default('open'),
  q: text(100).optional(),
  ownerId: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(200),
});
const CloseBody = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('won') }),
  z.strictObject({ status: z.literal('lost'), reason: text(300) }),
]);
const RangeQuery = z.strictObject({ from: DateOnly, to: DateOnly }).refine((q) => q.from <= q.to);
const LinkBody = z.strictObject({ customerId: uuid });

const ActivityBody = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('note'), summary: text(2000) }),
  z.strictObject({
    kind: z.enum(['call', 'meeting', 'message', 'task']),
    summary: text(2000),
    dueDate: DateOnly,
  }),
]);
const ActivityPatch = z
  .strictObject({ summary: text(2000), dueDate: DateOnly, done: z.boolean() })
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const ActivitiesQuery = z.strictObject({
  mine: z.enum(['true', 'false']).default('false'),
  limit: z.coerce.number().int().min(1).max(200).default(200),
});

const LEAD_SELECT = {
  id: true,
  title: true,
  contactName: true,
  phone: true,
  email: true,
  source: true,
  stageId: true,
  status: true,
  expectedValue: true,
  expectedClose: true,
  ownerId: true,
  customerId: true,
  lostReason: true,
  closedAt: true,
  createdAt: true,
} as const satisfies Prisma.CrmLeadSelect;

const viewLead = <T extends { expectedValue: Prisma.Decimal | null; expectedClose: Date | null }>(
  l: T,
) => ({
  ...l,
  expectedValue: l.expectedValue?.toFixed() ?? null,
  expectedClose: l.expectedClose ? fmt(l.expectedClose) : null,
});

@Controller('crm')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('crm')
export class CrmController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crm: CrmService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext(this.ctx(req), fn);
  }

  private ctx(req: AuthzRequest) {
    return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
  }

  private scope(req: AuthzRequest) {
    return leadScope(req.grants!, req.auth!.userId);
  }

  /** Runs `fn` once the opportunity is known to be one the caller sees. */
  private onLead<T>(req: AuthzRequest, id: string, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.inTenant(req, async (tx) => {
      await expectSeen(tx, this.scope(req), id);
      return fn(tx);
    });
  }

  private onActivity<T>(
    req: AuthzRequest,
    id: string,
    fn: (tx: TenantTx) => Promise<T>,
  ): Promise<T> {
    return this.inTenant(req, async (tx) => {
      const found = await tx.crmActivity.count({ where: { id, lead: this.scope(req) } });
      if (!found) throw new NotFoundException({ code: 'ACTIVITY_NOT_FOUND' });
      return fn(tx);
    });
  }

  private maySell(req: AuthzRequest, permission: string): boolean {
    return req.access!.modules.has('sales') && AuthzService.allows(req.grants!, permission);
  }

  /** Customers belong to sales: touching them from here takes that module and its permission. */
  private needSales(req: AuthzRequest, permission: string): void {
    if (this.maySell(req, permission)) return;
    throw new ForbiddenException(
      req.access!.modules.has('sales')
        ? { code: 'PERMISSION_DENIED', permission }
        : { code: 'MODULE_DISABLED', module: 'sales' },
    );
  }

  // ---------- stages ----------

  @Get('stages')
  @RequirePermission('crm.leads.view')
  async stages(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.crm.stages(tx, req.auth!.tenantId!));
  }

  @Post('stages')
  @HttpCode(201)
  @RequirePermission('crm.settings.manage')
  async addStage(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(StageBody)) body: z.infer<typeof StageBody>,
  ) {
    return this.inTenant(req, (tx) => this.crm.addStage(tx, this.ctx(req), body.name));
  }

  @Put('stages/order')
  @RequirePermission('crm.settings.manage')
  async orderStages(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(OrderBody)) body: z.infer<typeof OrderBody>,
  ) {
    await this.inTenant(req, (tx) => this.crm.orderStages(tx, this.ctx(req), body.ids));
    return body;
  }

  @Patch('stages/:id')
  @RequirePermission('crm.settings.manage')
  async renameStage(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(StageBody)) body: z.infer<typeof StageBody>,
  ) {
    await this.inTenant(req, (tx) => this.crm.renameStage(tx, this.ctx(req), id, body.name));
    return { id };
  }

  @Delete('stages/:id')
  @HttpCode(204)
  @RequirePermission('crm.settings.manage')
  async removeStage(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query(new ZodPipe(RemoveQuery)) q: z.infer<typeof RemoveQuery>,
  ): Promise<void> {
    await this.inTenant(req, (tx) => this.crm.removeStage(tx, this.ctx(req), id, q.moveTo));
  }

  // ---------- opportunities ----------

  /** Who an opportunity can be given to: anyone active, without needing members.view. */
  @Get('owners')
  @RequirePermission('crm.leads.view')
  async owners(@Req() req: AuthzRequest): Promise<{ userId: string; email: string }[]> {
    const rows = await this.inTenant(req, (tx) =>
      tx.membership.findMany({
        where: { status: 'active', expiresAt: null },
        select: { user: { select: { id: true, email: true } } },
        orderBy: { user: { email: 'asc' } },
      }),
    );
    return rows.map((m) => ({ userId: m.user.id, email: loginName(m.user.email) }));
  }

  /** The totals cover everything that matches, also when there are more rows than the limit. */
  @Get('leads')
  @RequirePermission('crm.leads.view')
  async leads(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(LeadsQuery)) q: z.infer<typeof LeadsQuery>,
  ) {
    const where: Prisma.CrmLeadWhereInput = {
      AND: [this.scope(req)],
      status: q.status,
      ...(q.ownerId ? { ownerId: q.ownerId } : {}),
      ...(q.q
        ? {
            OR: [
              { title: { contains: q.q, mode: 'insensitive' } },
              { contactName: { contains: q.q, mode: 'insensitive' } },
              { email: { contains: q.q, mode: 'insensitive' } },
              { phone: { contains: q.q } },
            ],
          }
        : {}),
    };
    return this.inTenant(req, async (tx) => {
      const rows = await tx.crmLead.findMany({
        where,
        select: {
          ...LEAD_SELECT,
          activities: {
            where: { doneAt: null },
            select: { kind: true, dueDate: true },
            orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
            take: 1,
          },
        },
        orderBy: q.status === 'open' ? { createdAt: 'desc' } : { closedAt: 'desc' },
        take: q.limit,
      });
      const totals = await tx.crmLead.groupBy({
        by: ['stageId'],
        where,
        _count: true,
        _sum: { expectedValue: true },
      });
      return {
        rows: rows.map(({ activities: [next], ...l }) => ({
          ...viewLead(l),
          next: next ? { kind: next.kind, dueDate: fmt(next.dueDate!) } : null,
        })),
        totals: totals.map((t) => ({
          stageId: t.stageId,
          count: t._count,
          value: t._sum.expectedValue?.toFixed() ?? '0',
        })),
      };
    });
  }

  @Get('leads/:id')
  @RequirePermission('crm.leads.view')
  async lead(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, async (tx) => {
      const l = await tx.crmLead.findFirst({
        where: { AND: [{ id }, this.scope(req)] },
        select: {
          ...LEAD_SELECT,
          notes: true,
          activities: {
            select: {
              id: true,
              kind: true,
              summary: true,
              dueDate: true,
              doneAt: true,
              createdBy: true,
              createdAt: true,
            },
            orderBy: { createdAt: 'desc' },
          },
        },
      });
      if (!l) throw new NotFoundException({ code: 'LEAD_NOT_FOUND' });
      const customer = l.customerId
        ? await tx.customer.findUnique({
            where: { id: l.customerId },
            select: { id: true, code: true, nameAr: true },
          })
        : null;
      const quotes = this.maySell(req, 'sales.invoices.view')
        ? await tx.salesOrder.findMany({
            where: { leadId: id },
            select: { id: true, number: true, status: true, date: true, total: true },
            orderBy: { createdAt: 'desc' },
          })
        : [];
      return {
        ...viewLead(l),
        customer,
        activities: l.activities.map((a) => ({
          ...a,
          dueDate: a.dueDate ? fmt(a.dueDate) : null,
        })),
        quotes: quotes.map((o) => ({ ...o, date: fmt(o.date), total: o.total.toFixed() })),
      };
    });
  }

  @Post('leads')
  @HttpCode(201)
  @RequirePermission('crm.leads.manage')
  async createLead(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(LeadBody)) body: z.infer<typeof LeadBody>,
  ) {
    if (body.customerId) this.needSales(req, 'sales.customers.view');
    return this.inTenant(req, (tx) => this.crm.createLead(tx, this.ctx(req), body));
  }

  @Patch('leads/:id')
  @RequirePermission('crm.leads.manage')
  async updateLead(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(LeadPatch)) body: z.infer<typeof LeadPatch>,
  ) {
    return this.onLead(req, id, (tx) => this.crm.updateLead(tx, this.ctx(req), id, body));
  }

  @Delete('leads/:id')
  @HttpCode(204)
  @RequirePermission('crm.leads.manage')
  async removeLead(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.onLead(req, id, (tx) => this.crm.removeLead(tx, this.ctx(req), id));
  }

  @Post('leads/:id/close')
  @HttpCode(200)
  @RequirePermission('crm.leads.manage')
  async closeLead(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CloseBody)) body: z.infer<typeof CloseBody>,
  ) {
    await this.onLead(req, id, (tx) => this.crm.closeLead(tx, this.ctx(req), id, body));
    return { id };
  }

  @Post('leads/:id/reopen')
  @HttpCode(200)
  @RequirePermission('crm.leads.manage')
  async reopenLead(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.onLead(req, id, (tx) => this.crm.reopenLead(tx, this.ctx(req), id));
    return { id };
  }

  /** The opportunity is a customer we already have. */
  @Put('leads/:id/customer')
  @RequirePermission('crm.leads.manage')
  async linkCustomer(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(LinkBody)) body: z.infer<typeof LinkBody>,
  ) {
    this.needSales(req, 'sales.customers.view');
    await this.onLead(req, id, (tx) =>
      this.crm.linkCustomer(tx, this.ctx(req), id, body.customerId),
    );
    return { id: body.customerId };
  }

  /** The opportunity becomes a new customer. */
  @Post('leads/:id/customer')
  @HttpCode(201)
  @RequirePermission('crm.leads.manage')
  async createCustomer(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CustomerBody)) body: z.infer<typeof CustomerBody>,
  ) {
    this.needSales(req, 'sales.customers.manage');
    return this.onLead(req, id, (tx) => this.crm.createCustomer(tx, this.ctx(req), id, body));
  }

  // ---------- reports ----------

  /** Won against lost among the opportunities closed in the period, by owner and by source. */
  @Get('reports/win-rate')
  @RequirePermission('crm.leads.view')
  async winRate(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(RangeQuery)) q: z.infer<typeof RangeQuery>,
  ) {
    return this.inTenant(req, (tx) =>
      winRate(tx, req.auth!.tenantId!, this.scope(req), q.from, q.to),
    );
  }

  // ---------- follow-ups ----------

  /** What is still to be done on open opportunities, the most overdue first. */
  @Get('activities')
  @RequirePermission('crm.leads.view')
  async activities(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ActivitiesQuery)) q: z.infer<typeof ActivitiesQuery>,
  ) {
    const me = req.auth!.userId;
    const rows = await this.inTenant(req, (tx) =>
      tx.crmActivity.findMany({
        where: {
          doneAt: null,
          lead: { status: 'open', ...this.scope(req) },
          ...(q.mine === 'true'
            ? { OR: [{ lead: { ownerId: me } }, { createdBy: me, lead: { ownerId: null } }] }
            : {}),
        },
        select: {
          id: true,
          kind: true,
          summary: true,
          dueDate: true,
          lead: {
            select: { id: true, title: true, contactName: true, phone: true, ownerId: true },
          },
        },
        orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
        take: q.limit,
      }),
    );
    return rows.map((a) => ({ ...a, dueDate: fmt(a.dueDate!) }));
  }

  @Post('leads/:id/activities')
  @HttpCode(201)
  @RequirePermission('crm.leads.manage')
  async addActivity(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ActivityBody)) body: z.infer<typeof ActivityBody>,
  ) {
    return this.onLead(req, id, (tx) => this.crm.addActivity(tx, this.ctx(req), id, body));
  }

  @Patch('activities/:id')
  @RequirePermission('crm.leads.manage')
  async updateActivity(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ActivityPatch)) body: z.infer<typeof ActivityPatch>,
  ) {
    await this.onActivity(req, id, (tx) => this.crm.updateActivity(tx, this.ctx(req), id, body));
    return { id };
  }

  @Delete('activities/:id')
  @HttpCode(204)
  @RequirePermission('crm.leads.manage')
  async removeActivity(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.onActivity(req, id, (tx) => this.crm.removeActivity(tx, id));
  }
}
