import {
  Body,
  Controller,
  Delete,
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
import { day } from './projects.service.js';
import { expectSeenProject, projectScope } from './project-link.js';
import { TasksService } from './tasks.service.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const uuid = z.string().uuid();

const Fields = {
  title: text(200),
  description: text(4000).nullable(),
  status: z.enum(['todo', 'doing', 'review', 'done']),
  highPriority: z.boolean(),
  assigneeId: uuid.nullable(),
  dueDate: DateOnly.nullable(),
  estimatedMinutes: z.number().int().min(1).max(10_000_000).nullable(),
  milestoneId: uuid.nullable(),
};
const TaskBody = z.strictObject(Fields).partial().required({ title: true });
const TaskPatch = z
  .strictObject(Fields)
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const MineQuery = z.strictObject({ all: z.enum(['true', 'false']).default('false') });

const SELECT = {
  id: true,
  title: true,
  description: true,
  status: true,
  highPriority: true,
  assigneeId: true,
  dueDate: true,
  estimatedMinutes: true,
  milestoneId: true,
  completedAt: true,
} as const satisfies Prisma.ProjectTaskSelect;

const DUE_FIRST = { dueDate: { sort: 'asc', nulls: 'last' } } as const;

/** Each task with the minutes logged on it, in one query for all of them. */
async function withMinutes<T extends { id: string; dueDate: Date | null }>(
  tx: TenantTx,
  tasks: T[],
) {
  const sums = await tx.projectTime.groupBy({
    by: ['taskId'],
    where: { taskId: { in: tasks.map((t) => t.id) } },
    _sum: { minutes: true },
  });
  const minutes = new Map(sums.map((s) => [s.taskId, s._sum.minutes ?? 0]));
  return tasks.map((t) => ({ ...t, dueDate: day(t.dueDate), minutes: minutes.get(t.id) ?? 0 }));
}

/** Listed before the projects controller, so that `tasks` is never read as a project id. */
@Controller('projects')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('projects')
export class TasksController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tasks: TasksService,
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

  private onTask<T>(req: AuthzRequest, id: string, fn: (tx: TenantTx) => Promise<T>) {
    return this.inTenant(req, async (tx) => {
      const found = await tx.projectTask.count({ where: { id, project: this.scope(req) } });
      if (!found) throw new NotFoundException({ code: 'TASK_NOT_FOUND' });
      return fn(tx);
    });
  }

  /** Open tasks of open projects, what is due first at the top. */
  @Get('tasks/mine')
  @RequirePermission('projects.projects.view')
  async mine(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(MineQuery)) q: z.infer<typeof MineQuery>,
  ) {
    return this.inTenant(req, async (tx) =>
      withMinutes(
        tx,
        await tx.projectTask.findMany({
          where: {
            status: { not: 'done' },
            project: { status: { in: ['active', 'on_hold'] }, AND: [this.scope(req)] },
            ...(q.all === 'true' ? {} : { assigneeId: req.auth!.userId }),
          },
          select: { ...SELECT, project: { select: { id: true, code: true, name: true } } },
          orderBy: [DUE_FIRST, { highPriority: 'desc' }, { createdAt: 'asc' }],
          take: 500,
        }),
      ),
    );
  }

  @Get(':id/tasks')
  @RequirePermission('projects.projects.view')
  async list(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, async (tx) => {
      await expectSeenProject(tx, this.scope(req), id);
      return withMinutes(
        tx,
        await tx.projectTask.findMany({
          where: { projectId: id },
          select: SELECT,
          orderBy: [{ highPriority: 'desc' }, DUE_FIRST, { createdAt: 'asc' }],
        }),
      );
    });
  }

  @Post(':id/tasks')
  @HttpCode(201)
  @RequirePermission('projects.tasks.manage')
  async create(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(TaskBody)) body: z.infer<typeof TaskBody>,
  ) {
    return this.inTenant(req, async (tx) => {
      await expectSeenProject(tx, this.scope(req), id);
      return this.tasks.create(tx, this.ctx(req), id, body);
    });
  }

  @Patch('tasks/:id')
  @RequirePermission('projects.projects.view')
  async update(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(TaskPatch)) body: z.infer<typeof TaskPatch>,
  ) {
    const manage = AuthzService.allows(req.grants!, 'projects.tasks.manage');
    await this.onTask(req, id, (tx) => this.tasks.update(tx, this.ctx(req), id, body, manage));
    return { id };
  }

  @Delete('tasks/:id')
  @HttpCode(204)
  @RequirePermission('projects.tasks.manage')
  async remove(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.onTask(req, id, (tx) => this.tasks.remove(tx, this.ctx(req), id));
  }
}
