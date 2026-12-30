import {
  Body,
  ConflictException,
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
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { Prisma, TenantTx } from '@trova/db';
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
import { committedCost } from './billing.service.js';
import { projectDocuments } from './documents.js';
import { expectSeenProject, projectScope } from './project-link.js';
import { day, ProjectsService } from './projects.service.js';
import { loginName } from '../auth/staff.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const uuid = z.string().uuid();
const money = z
  .string()
  .regex(/^\d{1,14}(\.\d{1,6})?$/)
  .nullable();
/** The rules of a cost centre code, which it also becomes. */
const code = z
  .string()
  .trim()
  .regex(/^[0-9A-Za-z.-]{1,20}$/);
const status = z.enum(['active', 'on_hold', 'done', 'cancelled']);

const Fields = {
  name: text(200),
  code,
  customerId: uuid.nullable(),
  managerId: uuid.nullable(),
  startDate: DateOnly.nullable(),
  dueDate: DateOnly.nullable(),
  contractValue: money,
  budget: money,
  hourlyCost: money,
  notes: text(4000).nullable(),
};
const CreateBody = z
  .strictObject({ ...Fields, orderId: uuid })
  .partial()
  .required({ name: true });
const PatchBody = z
  .strictObject(Fields)
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const StatusBody = z.strictObject({ status });
const ListQuery = z.strictObject({
  status: status.optional(),
  q: text(100).optional(),
  mine: z.enum(['true', 'false']).default('false'),
  limit: z.coerce.number().int().min(1).max(200).default(200),
});

const MilestoneFields = { name: text(200), dueDate: DateOnly.nullable(), amount: money };
const MilestoneBody = z.strictObject(MilestoneFields).partial().required({ name: true });
const MilestonePatch = z
  .strictObject({ ...MilestoneFields, reached: z.boolean() })
  .partial()
  .refine((b) => Object.keys(b).length > 0);

const MONEY_FIELDS = ['contractValue', 'budget', 'hourlyCost', 'amount'];

const PROJECT_SELECT = {
  id: true,
  code: true,
  name: true,
  status: true,
  customerId: true,
  managerId: true,
  startDate: true,
  dueDate: true,
  contractValue: true,
  budget: true,
  costCenterId: true,
} as const satisfies Prisma.ProjectSelect;

type Row = Prisma.ProjectGetPayload<{ select: typeof PROJECT_SELECT }>;

function codeTaken(err: unknown): never {
  // A cost centre made by hand does not wait for the lock on project codes.
  if ((err as { code?: string }).code === 'P2002') {
    throw new ConflictException({ code: 'PROJECT_CODE_TAKEN' });
  }
  throw err;
}

@Controller('projects')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('projects')
export class ProjectsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly projects: ProjectsService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext(this.ctx(req), fn);
  }

  private ctx(req: AuthzRequest) {
    return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
  }

  private scope(req: AuthzRequest) {
    return projectScope(req.grants!, req.auth!.userId);
  }

  private onProject<T>(req: AuthzRequest, id: string, fn: (tx: TenantTx) => Promise<T>) {
    return this.inTenant(req, async (tx) => {
      await expectSeenProject(tx, this.scope(req), id);
      return fn(tx);
    });
  }

  private onMilestone<T>(req: AuthzRequest, id: string, fn: (tx: TenantTx) => Promise<T>) {
    return this.inTenant(req, async (tx) => {
      const found = await tx.projectMilestone.count({
        where: { id, project: this.scope(req) },
      });
      if (!found) throw new NotFoundException({ code: 'MILESTONE_NOT_FOUND' });
      return fn(tx);
    });
  }

  private may(req: AuthzRequest, module: string, permission: string): boolean {
    return req.access!.modules.has(module) && AuthzService.allows(req.grants!, permission);
  }

  /** What belongs to another app takes that module and its permission. */
  private need(req: AuthzRequest, module: string, permission: string): void {
    if (this.may(req, module, permission)) return;
    throw new ForbiddenException(
      req.access!.modules.has(module)
        ? { code: 'PERMISSION_DENIED', permission }
        : { code: 'MODULE_DISABLED', module },
    );
  }

  private seesMoney(req: AuthzRequest): boolean {
    return AuthzService.allows(req.grants!, 'projects.finance.view');
  }

  /** Nobody writes an amount they are not allowed to read. */
  private checkMoney(req: AuthzRequest, body: object): void {
    if (this.seesMoney(req) || !MONEY_FIELDS.some((f) => f in body)) return;
    throw new ForbiddenException({
      code: 'PERMISSION_DENIED',
      permission: 'projects.finance.view',
    });
  }

  private async rows(tx: TenantTx, req: AuthzRequest, rows: Row[]) {
    const money = this.seesMoney(req);
    const ids = rows.map((r) => r.id);
    const { tasks, minutes } = await this.projects.progress(tx, req.auth!.tenantId!, ids);
    const customers = new Map(
      (
        await tx.customer.findMany({
          where: { id: { in: rows.flatMap((r) => r.customerId ?? []) } },
          select: { id: true, code: true, nameAr: true },
        })
      ).map((c) => [c.id, c]),
    );
    const finance =
      money && req.access!.modules.has('accounting')
        ? await this.projects.finance(
            tx,
            rows.map((r) => r.costCenterId),
          )
        : null;
    return rows.map((r) => {
      const f = finance?.get(r.costCenterId);
      return {
        id: r.id,
        code: r.code,
        name: r.name,
        status: r.status,
        customer: r.customerId ? (customers.get(r.customerId) ?? null) : null,
        managerId: r.managerId,
        startDate: day(r.startDate),
        dueDate: day(r.dueDate),
        tasks: tasks.get(r.id)!,
        minutes: minutes.get(r.id) ?? 0,
        contractValue: money ? (r.contractValue?.toFixed() ?? null) : null,
        budget: money ? (r.budget?.toFixed() ?? null) : null,
        finance: f ? { revenue: f.revenue, cost: f.cost, profit: f.profit } : null,
      };
    });
  }

  @Get()
  @RequirePermission('projects.projects.view')
  async list(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>,
  ) {
    const me = req.auth!.userId;
    const and: Prisma.ProjectWhereInput[] = [this.scope(req)];
    if (q.q) {
      and.push({
        OR: [
          { name: { contains: q.q, mode: 'insensitive' } },
          { code: { contains: q.q, mode: 'insensitive' } },
        ],
      });
    }
    if (q.mine === 'true') {
      and.push({ OR: [{ managerId: me }, { tasks: { some: { assigneeId: me } } }] });
    }
    return this.inTenant(req, async (tx) => {
      const rows = await tx.project.findMany({
        where: { status: q.status ?? { in: ['active', 'on_hold'] }, AND: and },
        select: PROJECT_SELECT,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: q.limit,
      });
      return this.rows(tx, req, rows);
    });
  }

  /** For the project pickers of documents and time entries. */
  @Get('options')
  @RequirePermission('projects.projects.view')
  async options(@Req() req: AuthzRequest, @Query('closed') closed?: string) {
    return this.inTenant(req, (tx) =>
      tx.project.findMany({
        // Closed ones are asked for where paperwork outlives the work: letters of guarantee.
        where: {
          ...(closed === 'true' ? {} : { status: { in: ['active', 'on_hold'] } }),
          AND: [this.scope(req)],
        },
        select: { id: true, code: true, name: true, customerId: true, status: true },
        orderBy: { code: 'asc' },
      }),
    );
  }

  /** Who a project or a task can be given to: anyone active, without needing members.view. */
  @Get('people')
  @RequirePermission('projects.projects.view')
  async people(@Req() req: AuthzRequest): Promise<{ userId: string; email: string }[]> {
    const rows = await this.inTenant(req, (tx) =>
      tx.membership.findMany({
        where: { status: 'active', expiresAt: null },
        select: { user: { select: { id: true, email: true } } },
        orderBy: { user: { email: 'asc' } },
      }),
    );
    return rows.map((m) => ({ userId: m.user.id, email: loginName(m.user.email) }));
  }

  @Get(':id')
  @RequirePermission('projects.projects.view')
  async one(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, async (tx) => {
      const p = await tx.project.findFirst({
        where: { AND: [{ id }, this.scope(req)] },
        select: {
          ...PROJECT_SELECT,
          notes: true,
          hourlyCost: true,
          closedAt: true,
          milestones: {
            select: { id: true, name: true, dueDate: true, amount: true, reachedAt: true },
            orderBy: [{ dueDate: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
          },
        },
      });
      if (!p) throw new NotFoundException({ code: 'PROJECT_NOT_FOUND' });
      const [row] = await this.rows(tx, req, [p]);
      const money = this.seesMoney(req);
      const hourlyCost = money ? (p.hourlyCost?.toFixed() ?? null) : null;
      const counts = await tx.projectTask.groupBy({
        by: ['milestoneId', 'status'],
        where: { projectId: id, milestoneId: { not: null } },
        _count: true,
      });
      let finance = null;
      if (row!.finance) {
        const f = (await this.projects.finance(tx, [p.costCenterId])).get(p.costCenterId)!;
        const timeCost = await this.projects.timeCost(
          tx,
          req.auth!.tenantId!,
          row!.minutes,
          hourlyCost,
        );
        const committed = await committedCost(tx, req.auth!.tenantId!, id);
        finance = { ...f, timeCost, committed };
      }
      return {
        ...row!,
        notes: p.notes,
        hourlyCost,
        closedAt: p.closedAt,
        milestones: p.milestones.map((m) => {
          const mine = counts.filter((c) => c.milestoneId === m.id);
          return {
            id: m.id,
            name: m.name,
            dueDate: day(m.dueDate),
            amount: money ? (m.amount?.toFixed() ?? null) : null,
            reachedAt: m.reachedAt,
            tasks: {
              total: mine.reduce((n, c) => n + c._count, 0),
              done: mine.find((c) => c.status === 'done')?._count ?? 0,
            },
          };
        }),
        finance,
      };
    });
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('projects.projects.manage')
  async create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(CreateBody)) body: z.infer<typeof CreateBody>,
  ) {
    this.checkMoney(req, body);
    if (body.orderId) this.need(req, 'sales', 'sales.invoices.create');
    else if (body.customerId) this.need(req, 'sales', 'sales.customers.view');
    return this.inTenant(req, (tx) => this.projects.create(tx, this.ctx(req), body)).catch(
      codeTaken,
    );
  }

  @Patch(':id')
  @RequirePermission('projects.projects.manage')
  async update(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(PatchBody)) body: z.infer<typeof PatchBody>,
  ) {
    this.checkMoney(req, body);
    if (body.customerId) this.need(req, 'sales', 'sales.customers.view');
    await this.onProject(req, id, (tx) => this.projects.update(tx, this.ctx(req), id, body)).catch(
      codeTaken,
    );
    return { id };
  }

  @Post(':id/status')
  @HttpCode(200)
  @RequirePermission('projects.projects.manage')
  async setStatus(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(StatusBody)) body: z.infer<typeof StatusBody>,
  ) {
    await this.onProject(req, id, (tx) =>
      this.projects.setStatus(tx, this.ctx(req), id, body.status),
    );
    return { id };
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('projects.projects.manage')
  async remove(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.onProject(req, id, (tx) => this.projects.remove(tx, this.ctx(req), id));
  }

  /** The documents that name the project; each part only for those who may open them. */
  @Get(':id/documents')
  @RequirePermission('projects.projects.view')
  async documents(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const rights = {
      sales: this.may(req, 'sales', 'sales.invoices.view'),
      orders: this.may(req, 'purchases', 'purchases.orders.view'),
      bills: this.may(req, 'purchases', 'purchases.invoices.view'),
      stock: this.may(req, 'inventory', 'inventory.adjustments.view'),
    };
    return this.inTenant(req, async (tx) => {
      await expectSeenProject(tx, this.scope(req), id);
      return projectDocuments(tx, id, rights);
    });
  }

  // ---------- milestones ----------

  @Post(':id/milestones')
  @HttpCode(201)
  @RequirePermission('projects.projects.manage')
  async addMilestone(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(MilestoneBody)) body: z.infer<typeof MilestoneBody>,
  ) {
    this.checkMoney(req, body);
    return this.onProject(req, id, (tx) => this.projects.addMilestone(tx, this.ctx(req), id, body));
  }

  @Patch('milestones/:id')
  @RequirePermission('projects.projects.manage')
  async updateMilestone(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(MilestonePatch)) body: z.infer<typeof MilestonePatch>,
  ) {
    this.checkMoney(req, body);
    await this.onMilestone(req, id, (tx) => this.projects.updateMilestone(tx, id, body));
    return { id };
  }

  @Delete('milestones/:id')
  @HttpCode(204)
  @RequirePermission('projects.projects.manage')
  async removeMilestone(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.onMilestone(req, id, (tx) => this.projects.removeMilestone(tx, id));
  }
}
