import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { toDate } from '../accounting/dates.js';
import { loginName } from '../auth/staff.js';
import { writeAudit } from '../common/audit.js';
import { day, lockOpen, today } from './projects.service.js';

export interface SiteLogInput {
  date: string;
  weather?: string | null;
  work?: string | null;
  issues?: string | null;
  lines: { kind: 'labour' | 'equipment'; name: string; count: number; hours?: string | null }[];
}

interface Ctx {
  tenantId: string;
  userId: string;
}

/** The site diary: one entry for each day of work on a project. */
@Injectable()
export class SiteDiaryService {
  async list(tx: TenantTx, projectId: string, month?: string) {
    const from = month ? toDate(`${month}-01`) : undefined;
    const to = from && new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1));
    const rows = await tx.projectSiteLog.findMany({
      where: { projectId, ...(from ? { date: { gte: from, lt: to } } : {}) },
      include: { lines: { orderBy: { position: 'asc' } } },
      orderBy: { date: 'desc' },
      take: 62,
    });
    const authors = new Map(
      (
        await tx.user.findMany({
          where: { id: { in: rows.map((r) => r.createdBy) } },
          select: { id: true, email: true },
        })
      ).map((u) => [u.id, loginName(u.email)]),
    );
    return rows.map((r) => ({
      id: r.id,
      date: day(r.date)!,
      weather: r.weather,
      work: r.work,
      issues: r.issues,
      author: authors.get(r.createdBy) ?? null,
      lines: r.lines.map((l) => ({
        kind: l.kind,
        name: l.name,
        count: l.count,
        hours: l.hours?.toString() ?? null,
      })),
    }));
  }

  async create(tx: TenantTx, ctx: Ctx, projectId: string, input: SiteLogInput) {
    await this.lock(tx, projectId);
    await this.check(tx, ctx, projectId, input);
    const log = await tx.projectSiteLog.create({
      data: { ...this.data(input), tenantId: ctx.tenantId, projectId, createdBy: ctx.userId },
      select: { id: true },
    });
    await this.writeLines(tx, ctx, log.id, input);
    await this.audit(tx, ctx, 'projects.site_log.create', log.id, input.date);
    return log;
  }

  async update(tx: TenantTx, ctx: Ctx, projectId: string, id: string, input: SiteLogInput) {
    await this.lock(tx, projectId);
    await this.find(tx, projectId, id);
    await this.check(tx, ctx, projectId, input, id);
    await tx.projectSiteLog.update({
      where: { id },
      data: this.data(input),
      select: { id: true },
    });
    await tx.projectSiteLogLine.deleteMany({ where: { logId: id } });
    await this.writeLines(tx, ctx, id, input);
    await this.audit(tx, ctx, 'projects.site_log.update', id, input.date);
  }

  async remove(tx: TenantTx, ctx: Ctx, projectId: string, id: string) {
    await this.lock(tx, projectId);
    await tx.$executeRaw`SELECT 1 FROM project_site_logs WHERE id = ${id}::uuid FOR UPDATE`;
    const log = await this.find(tx, projectId, id);
    // Its photos go with it, so they stop counting against the company's space.
    await tx.attachment.deleteMany({ where: { parentType: 'site_log', parentId: id } });
    await tx.projectSiteLog.delete({ where: { id }, select: { id: true } });
    await this.audit(tx, ctx, 'projects.site_log.delete', id, day(log.date)!);
  }

  /** One writer of a project's diary at a time, so that a date is not taken twice. */
  private async lock(tx: TenantTx, projectId: string) {
    await lockOpen(tx, projectId);
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`site-diary:${projectId}`}, 0))`;
  }

  private data(input: SiteLogInput) {
    return {
      date: toDate(input.date),
      weather: input.weather ?? null,
      work: input.work ?? null,
      issues: input.issues ?? null,
    };
  }

  private async writeLines(tx: TenantTx, ctx: Ctx, logId: string, input: SiteLogInput) {
    await tx.projectSiteLogLine.createMany({
      data: input.lines.map((l, position) => ({
        tenantId: ctx.tenantId,
        logId,
        position,
        kind: l.kind,
        name: l.name,
        count: l.count,
        hours: l.hours ?? null,
      })),
    });
  }

  private async check(tx: TenantTx, ctx: Ctx, projectId: string, input: SiteLogInput, id?: string) {
    if (!input.work && !input.issues && !input.lines.length) {
      throw new BadRequestException({ code: 'SITE_LOG_EMPTY' });
    }
    if (input.date > (await today(tx, ctx.tenantId))) {
      throw new BadRequestException({ code: 'DATE_IN_FUTURE' });
    }
    const taken = await tx.projectSiteLog.findFirst({
      where: { projectId, date: toDate(input.date), ...(id ? { id: { not: id } } : {}) },
      select: { id: true },
    });
    if (taken) throw new ConflictException({ code: 'SITE_LOG_EXISTS' });
  }

  private async find(tx: TenantTx, projectId: string, id: string) {
    const log = await tx.projectSiteLog.findFirst({ where: { id, projectId } });
    if (!log) throw new NotFoundException({ code: 'SITE_LOG_NOT_FOUND' });
    return log;
  }

  private audit(tx: TenantTx, ctx: Ctx, action: string, id: string, date: string) {
    return writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action,
      entity: 'project_site_log',
      entityId: id,
      after: { date },
    });
  }
}
