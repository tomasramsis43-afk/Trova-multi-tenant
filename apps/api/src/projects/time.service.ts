import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { addDays, fmt, toDate } from '../accounting/dates.js';
import { writeAudit } from '../common/audit.js';
import { liveInvoices } from './billed.js';
import { expectMember, lockOpen, today, type Ctx } from './projects.service.js';

const DAY_MINUTES = 1440;

export interface TimeInput {
  date?: string;
  minutes?: number;
  note?: string | null;
  taskId?: string | null;
}

/** What the caller may do with hours: their own, or the whole team's. */
export interface TimeRights {
  log: boolean;
  manage: boolean;
}

@Injectable()
export class TimeService {
  async create(
    tx: TenantTx,
    ctx: Ctx,
    projectId: string,
    input: TimeInput & { date: string; minutes: number; userId?: string },
    rights: TimeRights,
  ): Promise<{ id: string }> {
    const userId = input.userId ?? ctx.userId;
    this.mayTouch(ctx, userId, rights);
    await lockOpen(tx, projectId);
    if (userId !== ctx.userId) await expectMember(tx, userId);
    await this.expectTask(tx, projectId, input.taskId);
    await this.checkDay(tx, ctx.tenantId, userId, input.date, input.minutes);
    const entry = await tx.projectTime.create({
      data: {
        tenantId: ctx.tenantId,
        projectId,
        userId,
        taskId: input.taskId ?? null,
        date: toDate(input.date),
        minutes: input.minutes,
        note: input.note ?? null,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    if (userId !== ctx.userId) await this.audit(tx, ctx, 'create', entry.id, userId);
    return entry;
  }

  async update(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: TimeInput,
    rights: TimeRights,
  ): Promise<void> {
    const old = await this.entry(tx, ctx, id, rights);
    await this.expectTask(tx, old.projectId, input.taskId);
    const date = input.date ?? fmt(old.date);
    await this.checkDay(tx, ctx.tenantId, old.userId, date, input.minutes ?? old.minutes, id);
    await tx.projectTime.update({
      where: { id },
      data: { ...input, date: toDate(date) },
      select: { id: true },
    });
    if (old.userId !== ctx.userId) await this.audit(tx, ctx, 'update', id, old.userId);
  }

  async remove(tx: TenantTx, ctx: Ctx, id: string, rights: TimeRights): Promise<void> {
    const old = await this.entry(tx, ctx, id, rights);
    await tx.projectTime.delete({ where: { id }, select: { id: true } });
    if (old.userId !== ctx.userId) await this.audit(tx, ctx, 'delete', id, old.userId);
  }

  private mayTouch(ctx: Ctx, userId: string, rights: TimeRights): void {
    if (rights.manage || (rights.log && userId === ctx.userId)) return;
    throw new ForbiddenException({
      code: 'PERMISSION_DENIED',
      permission: userId === ctx.userId ? 'projects.time.log' : 'projects.time.manage',
    });
  }

  private async entry(tx: TenantTx, ctx: Ctx, id: string, rights: TimeRights) {
    const entry = await tx.projectTime.findUnique({ where: { id } });
    if (!entry) throw new NotFoundException({ code: 'TIME_NOT_FOUND' });
    this.mayTouch(ctx, entry.userId, rights);
    await lockOpen(tx, entry.projectId);
    // Read again under the lock, which billing takes alone.
    const { invoiceId } = await tx.projectTime.findUniqueOrThrow({
      where: { id },
      select: { invoiceId: true },
    });
    if (invoiceId && (await liveInvoices(tx, [invoiceId])).has(invoiceId)) {
      throw new ConflictException({ code: 'TIME_BILLED' });
    }
    return entry;
  }

  private async expectTask(
    tx: TenantTx,
    projectId: string,
    taskId: string | null | undefined,
  ): Promise<void> {
    if (taskId && !(await tx.projectTask.count({ where: { id: taskId, projectId } }))) {
      throw new BadRequestException({ code: 'TASK_NOT_FOUND' });
    }
  }

  /** One person has 24 hours in a day; the lock makes two entries at once count each other. */
  private async checkDay(
    tx: TenantTx,
    tenantId: string,
    userId: string,
    date: string,
    minutes: number,
    except?: string,
  ): Promise<void> {
    const day = toDate(date);
    if (day > addDays(toDate(await today(tx, tenantId)), 1)) {
      throw new BadRequestException({ code: 'TIME_IN_FUTURE' });
    }
    const key = `project_time:${tenantId}:${userId}:${date}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
    const { _sum } = await tx.projectTime.aggregate({
      where: { userId, date: day, ...(except ? { id: { not: except } } : {}) },
      _sum: { minutes: true },
    });
    if ((_sum.minutes ?? 0) + minutes > DAY_MINUTES) {
      throw new ConflictException({ code: 'TIME_OVER_DAY' });
    }
  }

  private audit(tx: TenantTx, ctx: Ctx, verb: string, entityId: string, userId: string) {
    return writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: `projects.time.${verb}`,
      entity: 'project_time',
      entityId,
      after: { userId },
    });
  }
}
