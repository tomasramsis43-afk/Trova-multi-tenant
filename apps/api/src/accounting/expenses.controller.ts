import { Body, Controller, Get, HttpCode, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { add } from '@trova/money';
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
import { guardProject, projectScope, requireProjectAccess } from '../projects/project-link.js';
import { fmt } from './dates.js';
import { createExpenseVoucher, ExpenseBody, type ExpenseInput } from './expense-voucher.js';
import { JournalService } from './journal.service.js';

const ListQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(200).default(100),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

@Controller('accounting/expense-vouchers')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('accounting')
export class ExpenseVouchersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly journal: JournalService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  /** What the form offers, for a company without the sales or purchases modules. */
  @Get('options')
  @RequirePermission('accounting.journal.post')
  async options(@Req() req: AuthzRequest) {
    return this.inTenant(req, async (tx) => {
      const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
        where: { id: req.auth!.tenantId! },
        select: { baseCurrency: true },
      });
      const [accounts, taxCodes, branches] = await Promise.all([
        tx.account.findMany({
          where: {
            isActive: true,
            isPostable: true,
            controlKind: null,
            type: { in: ['asset', 'expense'] },
            // The amount is written in the company's currency only.
            OR: [{ currency: null }, { currency: baseCurrency }],
          },
          select: { id: true, code: true, nameAr: true, type: true },
          orderBy: { code: 'asc' },
        }),
        tx.taxCode.findMany({
          where: { isActive: true },
          select: { id: true, nameAr: true, rate: true },
          orderBy: { code: 'asc' },
        }),
        tx.branch.findMany({
          where: { isActive: true },
          select: { id: true, nameAr: true },
          orderBy: { code: 'asc' },
        }),
      ]);
      return {
        accounts,
        taxCodes: taxCodes.map((t) => ({ ...t, rate: t.rate.toFixed() })),
        branches,
      };
    });
  }

  @Get()
  @RequirePermission('accounting.journal.view')
  async list(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>,
  ) {
    // Projects are named only to who may see them.
    const mayProjects =
      req.access!.modules.has('projects') &&
      AuthzService.allows(req.grants!, 'projects.projects.view');
    const { rows, projects } = await this.inTenant(req, async (tx) => {
      const rows = await tx.expenseVoucher.findMany({
        include: {
          entry: {
            select: {
              number: true,
              date: true,
              status: true,
              memo: true,
              lines: { select: { costCenterId: true }, orderBy: { lineNo: 'asc' }, take: 1 },
            },
          },
        },
        orderBy: [{ entry: { date: 'desc' } }, { entryId: 'desc' }],
        take: q.limit,
        skip: q.offset,
      });
      const centres = rows.flatMap((r) => r.entry.lines[0]?.costCenterId ?? []);
      const projects = mayProjects
        ? await tx.project.findMany({
            where: {
              AND: [{ costCenterId: { in: centres } }, projectScope(req.grants!, req.auth!.userId)],
            },
            select: { id: true, code: true, name: true, costCenterId: true },
          })
        : [];
      return { rows, projects };
    });
    const byCentre = new Map(projects.map(({ costCenterId, ...p }) => [costCenterId, p]));
    return rows.map((r) => ({
      id: r.entryId,
      entryId: r.entryId,
      number: r.entry.number,
      date: fmt(r.entry.date),
      status: r.entry.status,
      memo: r.entry.memo,
      payee: r.payee,
      net: r.net.toFixed(),
      tax: r.tax.toFixed(),
      total: add(r.net.toFixed(), r.tax.toFixed()),
      project: byCentre.get(r.entry.lines[0]?.costCenterId ?? '') ?? null,
    }));
  }

  /**
   * Posted at once, or left waiting when a journal approval policy covers it. It is reversed, like
   * any manual entry, from the journal.
   */
  @Post()
  @HttpCode(201)
  @RequirePermission('accounting.journal.post')
  async create(@Req() req: AuthzRequest, @Body(new ZodPipe(ExpenseBody)) body: ExpenseInput) {
    const ctx = { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
    requireProjectAccess(req, body.projectId);
    return this.inTenant(req, async (tx) => {
      await guardProject(tx, req, body);
      return createExpenseVoucher(tx, this.journal, ctx, req.grants!, body);
    });
  }
}
