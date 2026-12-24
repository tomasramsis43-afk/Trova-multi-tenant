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
import { DateOnly, fmt, toDate } from '../accounting/dates.js';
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
import { expectSeenProject, projectScope } from './project-link.js';
import { TimeService, type TimeRights } from './time.service.js';

const uuid = z.string().uuid();
const Fields = {
  date: DateOnly,
  minutes: z.number().int().min(1).max(1440),
  note: z.string().trim().min(1).max(500).nullable(),
  taskId: uuid.nullable(),
};
const TimeBody = z.strictObject({
  ...Fields,
  note: Fields.note.optional(),
  taskId: Fields.taskId.optional(),
  userId: uuid.optional(),
});
const TimePatch = z
  .strictObject(Fields)
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const ListQuery = z.strictObject({
  from: DateOnly.optional(),
  to: DateOnly.optional(),
  projectId: uuid.optional(),
  userId: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

/** Listed before the projects controller, so that `time` is never read as a project id. */
@Controller('projects')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('projects')
export class TimeController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly time: TimeService,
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

  /** Own entries, and those of the projects the caller sees. */
  private reach(req: AuthzRequest): Prisma.ProjectTimeWhereInput {
    const project = this.scope(req);
    // Prisma drops an empty condition from an OR, which would leave only the own entries.
    return Object.keys(project).length ? { OR: [{ userId: req.auth!.userId }, { project }] } : {};
  }

  /** Hours already logged stay their writer's to correct, whoever the project belongs to. */
  private onEntry<T>(req: AuthzRequest, id: string, fn: (tx: TenantTx) => Promise<T>) {
    return this.inTenant(req, async (tx) => {
      const found = await tx.projectTime.count({ where: { AND: [{ id }, this.reach(req)] } });
      if (!found) throw new NotFoundException({ code: 'TIME_NOT_FOUND' });
      return fn(tx);
    });
  }

  private rights(req: AuthzRequest): TimeRights {
    return {
      log: AuthzService.allows(req.grants!, 'projects.time.log'),
      manage: AuthzService.allows(req.grants!, 'projects.time.manage'),
    };
  }

  /** One's own hours, unless allowed to manage the team's or to see what projects cost. */
  @Get('time')
  @RequirePermission('projects.projects.view')
  async list(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>,
  ) {
    const team =
      this.rights(req).manage || AuthzService.allows(req.grants!, 'projects.finance.view');
    const and: Prisma.ProjectTimeWhereInput[] = team
      ? [this.reach(req)]
      : [{ userId: req.auth!.userId }];
    const where: Prisma.ProjectTimeWhereInput = {
      AND: and,
      ...(q.userId ? { userId: q.userId } : {}),
      ...(q.projectId ? { projectId: q.projectId } : {}),
      ...(q.from || q.to
        ? {
            date: {
              ...(q.from ? { gte: toDate(q.from) } : {}),
              ...(q.to ? { lte: toDate(q.to) } : {}),
            },
          }
        : {}),
    };
    return this.inTenant(req, async (tx) => {
      const rows = await tx.projectTime.findMany({
        where,
        select: {
          id: true,
          date: true,
          minutes: true,
          note: true,
          userId: true,
          project: { select: { id: true, code: true, name: true } },
          task: { select: { id: true, title: true } },
        },
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
        take: q.limit,
      });
      // The total covers everything that matches, also when there are more rows than the limit.
      const { _sum } = await tx.projectTime.aggregate({ where, _sum: { minutes: true } });
      return {
        rows: rows.map((r) => ({ ...r, date: fmt(r.date) })),
        totalMinutes: _sum.minutes ?? 0,
      };
    });
  }

  @Post(':id/time')
  @HttpCode(201)
  @RequirePermission('projects.projects.view')
  async create(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(TimeBody)) body: z.infer<typeof TimeBody>,
  ) {
    return this.inTenant(req, async (tx) => {
      await expectSeenProject(tx, this.scope(req), id);
      return this.time.create(tx, this.ctx(req), id, body, this.rights(req));
    });
  }

  @Patch('time/:id')
  @RequirePermission('projects.projects.view')
  async update(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(TimePatch)) body: z.infer<typeof TimePatch>,
  ) {
    await this.onEntry(req, id, (tx) =>
      this.time.update(tx, this.ctx(req), id, body, this.rights(req)),
    );
    return { id };
  }

  @Delete('time/:id')
  @HttpCode(204)
  @RequirePermission('projects.projects.view')
  async remove(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.onEntry(req, id, (tx) => this.time.remove(tx, this.ctx(req), id, this.rights(req)));
  }
}
