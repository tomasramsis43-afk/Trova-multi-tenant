import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { fmt, toDate } from '../accounting/dates.js';
import { writeAudit } from '../common/audit.js';
import { PrismaService } from '../database/prisma.service.js';
import { enqueue } from '../jobs/queue.js';
import { JobWorker, type ClaimedJob } from '../jobs/worker.service.js';
import { NotifyService } from '../notifications/notify.service.js';
import { isClosed } from './project-link.js';
import { expectMember, lockOpen, type Ctx } from './projects.service.js';

export const TASK_DUE_QUEUE = 'projects.task_due';

export interface TaskInput {
  title?: string;
  description?: string | null;
  status?: 'todo' | 'doing' | 'review' | 'done';
  highPriority?: boolean;
  assigneeId?: string | null;
  dueDate?: string | null;
  estimatedMinutes?: number | null;
  milestoneId?: string | null;
}

@Injectable()
export class TasksService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly worker: JobWorker,
    private readonly notify: NotifyService,
  ) {}

  onModuleInit(): void {
    this.worker.register(TASK_DUE_QUEUE, (job) => this.remind(job));
  }

  async create(
    tx: TenantTx,
    ctx: Ctx,
    projectId: string,
    input: TaskInput & { title: string },
  ): Promise<{ id: string }> {
    await lockOpen(tx, projectId);
    await this.expectMilestone(tx, projectId, input.milestoneId);
    if (input.assigneeId) await expectMember(tx, input.assigneeId);
    const { dueDate, ...fields } = input;
    const task = await tx.projectTask.create({
      data: {
        ...fields,
        dueDate: dueDate ? toDate(dueDate) : null,
        completedAt: input.status === 'done' ? new Date() : null,
        tenantId: ctx.tenantId,
        projectId,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    if (input.assigneeId) {
      await this.tellAssignee(tx, ctx, projectId, input.title, input.assigneeId);
    }
    if (dueDate && input.status !== 'done') {
      await this.queueReminder(tx, ctx.tenantId, task.id, dueDate);
    }
    return task;
  }

  /** Without `manage`, only the status of one's own task may change. */
  async update(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: TaskInput,
    manage: boolean,
  ): Promise<void> {
    const old = await this.task(tx, id);
    const ownMove = old.assigneeId === ctx.userId && Object.keys(input).join() === 'status';
    if (!manage && !ownMove) {
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        permission: 'projects.tasks.manage',
      });
    }
    await lockOpen(tx, old.projectId);
    await this.expectMilestone(tx, old.projectId, input.milestoneId);
    const newAssignee =
      input.assigneeId && input.assigneeId !== old.assigneeId ? input.assigneeId : null;
    if (newAssignee) await expectMember(tx, newAssignee);
    const { dueDate, ...fields } = input;
    await tx.projectTask.update({
      where: { id },
      data: {
        ...fields,
        ...(dueDate !== undefined ? { dueDate: dueDate ? toDate(dueDate) : null } : {}),
        // Done twice keeps the first time.
        ...(input.status
          ? { completedAt: input.status === 'done' ? (old.completedAt ?? new Date()) : null }
          : {}),
      },
      select: { id: true },
    });
    if (newAssignee) {
      await this.tellAssignee(tx, ctx, old.projectId, input.title ?? old.title, newAssignee);
    }
    if (dueDate) await this.queueReminder(tx, ctx.tenantId, id, dueDate);
  }

  async remove(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    const task = await this.task(tx, id);
    await lockOpen(tx, task.projectId);
    // Holds off time being logged on it meanwhile.
    await tx.$executeRaw`SELECT 1 FROM project_tasks WHERE id = ${id}::uuid FOR UPDATE`;
    if (await tx.projectTime.count({ where: { taskId: id } })) {
      throw new ConflictException({ code: 'TASK_HAS_TIME' });
    }
    await tx.projectTask.delete({ where: { id }, select: { id: true } });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'projects.task.delete',
      entity: 'project_task',
      entityId: id,
      after: { projectId: task.projectId },
    });
  }

  private async task(tx: TenantTx, id: string) {
    const task = await tx.projectTask.findUnique({ where: { id } });
    if (!task) throw new NotFoundException({ code: 'TASK_NOT_FOUND' });
    return task;
  }

  private async expectMilestone(
    tx: TenantTx,
    projectId: string,
    id: string | null | undefined,
  ): Promise<void> {
    if (id && !(await tx.projectMilestone.count({ where: { id, projectId } }))) {
      throw new BadRequestException({ code: 'MILESTONE_NOT_FOUND' });
    }
  }

  private async tellAssignee(
    tx: TenantTx,
    ctx: Ctx,
    projectId: string,
    title: string,
    assigneeId: string,
  ): Promise<void> {
    if (assigneeId === ctx.userId) return;
    await this.notify.notify(tx, ctx.tenantId, [assigneeId], {
      kind: 'projects.assigned',
      titleAr: `أُسندت إليك مهمة: ${title}`,
      titleEn: `A task was assigned to you: ${title}`,
      link: `/projects/${projectId}?tab=tasks`,
    });
  }

  /** Eight in the morning of the due day by the company's clock; a day already begun has none. */
  private async queueReminder(
    tx: TenantTx,
    tenantId: string,
    taskId: string,
    dueDate: string,
  ): Promise<void> {
    const { timezone } = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { timezone: true },
    });
    const [row] = await tx.$queryRaw<{ at: Date; ahead: boolean }[]>`
      SELECT at, at > now() AS ahead
        FROM (SELECT (${dueDate}::date + time '08:00') AT TIME ZONE ${timezone} AS at) t`;
    if (!row!.ahead) return;
    await enqueue(
      tx,
      TASK_DUE_QUEUE,
      { taskId, dueDate },
      { runAt: row!.at, dedupeKey: `${TASK_DUE_QUEUE}:${taskId}:${dueDate}` },
    );
  }

  /** Says nothing when the task is done, moved, unassigned or gone, or its project closed. */
  private async remind(job: ClaimedJob): Promise<void> {
    if (!job.tenant_id) return;
    const tenantId = job.tenant_id;
    const { taskId, dueDate } = job.payload as { taskId: string; dueDate: string };
    await this.prisma.forTenant(tenantId, async (tx) => {
      const t = await tx.projectTask.findUnique({
        where: { id: taskId },
        include: { project: { select: { id: true, name: true, status: true } } },
      });
      if (!t?.dueDate || !t.assigneeId || t.status === 'done') return;
      if (fmt(t.dueDate) !== dueDate || isClosed(t.project.status)) return;
      if (!(await tx.tenantModule.count({ where: { moduleKey: 'projects' } }))) return;
      const userId = t.assigneeId;
      if (!(await tx.membership.count({ where: { userId, status: 'active', expiresAt: null } })))
        return;
      await this.notify.notify(tx, tenantId, [userId], {
        kind: 'projects.task_due',
        titleAr: `مهمة مستحقة اليوم: ${t.title}`,
        titleEn: `Task due today: ${t.title}`,
        bodyAr: t.project.name,
        bodyEn: t.project.name,
        link: `/projects/${t.project.id}?tab=tasks`,
      });
    });
  }
}
