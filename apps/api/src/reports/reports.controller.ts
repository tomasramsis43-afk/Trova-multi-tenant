import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Prisma, type TenantTx } from '@trova/db';
import { add } from '@trova/money';
import { z } from 'zod';
import { DateOnly, addDays, toDate } from '../accounting/dates.js';
import { SessionGuard } from '../auth/session.guard.js';
import { inBranchScope, scopeFor, type BranchScope } from '../authz/branch-scope.js';
import { PermissionGuard, type AuthzRequest } from '../authz/permission.guard.js';
import { writeAudit } from '../common/audit.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { ctxOf, inTenant } from '../restaurant/common.js';
import { REPORTS } from './registry.js';
import type { ReportDef, Row } from './types.js';

const Query_ = z.strictObject({
  from: DateOnly.optional(),
  to: DateOnly.optional(),
  branchId: z.string().uuid().optional(),
});

/** More would not be read on a screen, and totals of a cut list would be wrong ones. */
const MOST_ROWS = 5000;
const LONGEST_DAYS = 3 * 366;

const narrower = (a: BranchScope, b: BranchScope): BranchScope =>
  a.kind === 'company'
    ? b
    : b.kind === 'company'
      ? a
      : { kind: 'branches', ids: new Set([...a.ids].filter((id) => b.ids.has(id))) };

/** Where this user may read the report: every permission it needs, held there. Null: nowhere. */
function scopeOf(req: AuthzRequest, def: ReportDef): BranchScope | null {
  if (!req.access!.modules.has(def.module)) return null;
  const scope = def.needs.map((key) => scopeFor(req.grants!, key)).reduce(narrower);
  if (scope.kind === 'company') return scope;
  return def.company || !scope.ids.size ? null : scope;
}

/** The operational reports of every line of business, behind one address and one set of rules. */
@Controller('reports')
@UseGuards(SessionGuard, PermissionGuard)
export class ReportsController {
  constructor(private readonly prisma: PrismaService) {}

  /** The reports this user may open, and the branches each can be narrowed to. */
  @Get()
  async list(@Req() req: AuthzRequest) {
    const open = REPORTS.flatMap((def) => {
      const scope = scopeOf(req, def);
      return scope ? [{ def, scope }] : [];
    });
    if (!open.length) return { reports: [] };
    const branches = await inTenant(this.prisma, req, (tx) =>
      tx.branch.findMany({
        select: { id: true, nameAr: true, nameEn: true },
        orderBy: { createdAt: 'asc' },
      }),
    );
    return {
      reports: open.map(({ def, scope }) => ({
        id: def.id,
        branches: def.company ? [] : branches.filter((b) => inBranchScope(scope, b.id)),
      })),
    };
  }

  @Get(':id')
  async run(
    @Req() req: AuthzRequest,
    @Param('id') id: string,
    @Query(new ZodPipe(Query_)) q: z.infer<typeof Query_>,
  ) {
    const def = REPORTS.find((r) => r.id === id);
    if (!def) throw new NotFoundException({ code: 'REPORT_NOT_FOUND' });
    const scope = scopeOf(req, def);
    if (!scope) {
      throw new ForbiddenException({ code: 'PERMISSION_DENIED', permission: def.needs[0] });
    }
    if (q.branchId && (def.company || !inBranchScope(scope, q.branchId))) {
      throw new ForbiddenException({ code: 'PERMISSION_DENIED', permission: def.needs[0] });
    }
    const ids = q.branchId ? [q.branchId] : scope.kind === 'company' ? null : [...scope.ids];
    const ctx = ctxOf(req);
    const read = async (tx: TenantTx) => {
      const { timezone, baseCurrency } = await tx.tenant.findUniqueOrThrow({
        where: { id: ctx.tenantId },
        select: { timezone: true, baseCurrency: true },
      });
      const today = toDate(
        new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date()),
      );
      let from = today;
      let to = today;
      if (def.period === 'range') {
        if (!q.from || !q.to) throw new BadRequestException({ code: 'DATE_RANGE' });
        from = toDate(q.from);
        to = toDate(q.to);
        if (from > to) throw new BadRequestException({ code: 'DATE_RANGE' });
        if (addDays(from, def.days ?? LONGEST_DAYS) < to) {
          throw new BadRequestException({ code: 'RANGE_TOO_LARGE' });
        }
      }
      const { rows, figures } = await def.run({
        tx,
        ctx,
        from,
        to,
        today,
        timezone,
        currency: baseCurrency,
        inBranch: (column) =>
          ids ? Prisma.sql`${column} = ANY(${ids}::uuid[])` : Prisma.sql`true`,
      });
      if (rows.length > (def.most ?? MOST_ROWS))
        throw new BadRequestException({ code: 'RANGE_TOO_LARGE' });
      if (def.personal) {
        await writeAudit(tx, {
          tenantId: ctx.tenantId,
          actorId: ctx.userId,
          action: 'report.view',
          entity: 'report',
          entityId: def.id,
          after: { ...q, rows: rows.length },
        });
      }
      const totals: Row = {};
      for (const key of def.sums ?? []) {
        totals[key] = add('0', ...rows.map((r) => String(r[key] ?? '0')));
      }
      return { id: def.id, rows, totals, figures: figures ?? {} };
    };
    // A year of a busy company takes longer than an ordinary screen is allowed.
    return this.prisma.forContext(ctx, read, { timeout: 60_000 });
  }
}
