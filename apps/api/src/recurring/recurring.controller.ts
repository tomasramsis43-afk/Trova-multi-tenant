import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UseGuards,
  type Type,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { DateOnly, fmt } from '../accounting/dates.js';
import { SessionGuard } from '../auth/session.guard.js';
import {
  BranchScoped,
  branchWhere,
  COMPANY_SCOPE,
  inBranchScope,
  type BranchScope,
} from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Kind } from './payload.js';
import { RecurringService, requireWrite } from './recurring.service.js';
import { FREQUENCIES } from './schedule.js';

const TemplateBody = z.strictObject({
  name: z.string().trim().min(1).max(160),
  frequency: z.enum(FREQUENCIES),
  startDate: DateOnly,
  endDate: DateOnly.nullable().optional(),
  /** Checked by kind, in the service (payload.ts). */
  payload: z.record(z.string(), z.unknown()),
});
const DueBody = z.strictObject({ dueDate: DateOnly });
const ConfirmBody = z.strictObject({
  date: DateOnly.optional(),
  /** The template's version the person was looking at. */
  version: z.number().int(),
});

type Template = z.infer<typeof TemplateBody>;

const uuid = () => new ParseUUIDPipe();

function ctxOf(req: AuthzRequest) {
  return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
}

/**
 * One set of routes for each kind, so each route names the permission of the document itself.
 * Only invoices have branch-scoped routes, as when they are made by hand.
 */
function routes(opts: {
  path: string;
  kind: Kind;
  module: string;
  view: string;
  write: string;
  branches: boolean;
}): Type<unknown> {
  const { kind } = opts;
  const Scoped = (): MethodDecorator => (opts.branches ? BranchScoped() : () => {});
  const scopeOf = (req: AuthzRequest): BranchScope => req.branchScope ?? COMPANY_SCOPE;

  @Controller(`recurring/${opts.path}`)
  @UseGuards(SessionGuard, PermissionGuard)
  @RequireModule(opts.module)
  class RecurringController {
    constructor(
      readonly prisma: PrismaService,
      readonly recurring: RecurringService,
    ) {}

    inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
      return this.prisma.forContext(ctxOf(req), fn, { timeout: 60_000 });
    }

    @Get()
    @RequirePermission(opts.view)
    @Scoped()
    async list(@Req() req: AuthzRequest) {
      return this.inTenant(req, async (tx) => {
        const rows = await tx.recurringTemplate.findMany({
          where: { kind, ...branchWhere(scopeOf(req)) },
          include: {
            occurrences: {
              where: { status: 'pending' },
              select: { id: true, dueDate: true },
              orderBy: { dueDate: 'asc' },
            },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 500,
        });
        return rows.map((r) => ({
          id: r.id,
          name: r.name,
          frequency: r.frequency,
          startDate: fmt(r.startDate),
          endDate: r.endDate && fmt(r.endDate),
          nextDue: r.nextDue && fmt(r.nextDue),
          paused: r.paused,
          version: r.version,
          amount: r.amount.toFixed(),
          party: r.party,
          lastError: r.lastError,
          pending: r.occurrences.map((o) => ({ id: o.id, dueDate: fmt(o.dueDate) })),
        }));
      });
    }

    /** What "make recurring" starts from: the lines of a document that exists. */
    @Get('source/:docId')
    @RequirePermission(opts.view)
    @Scoped()
    async source(@Req() req: AuthzRequest, @Param('docId', uuid()) docId: string) {
      return this.inTenant(req, (tx) =>
        sourceOf(tx, req.auth!.tenantId!, kind, scopeOf(req), docId),
      );
    }

    @Get(':id')
    @RequirePermission(opts.view)
    @Scoped()
    async one(@Req() req: AuthzRequest, @Param('id', uuid()) id: string) {
      const scope = scopeOf(req);
      return this.inTenant(req, async (tx) => {
        const t = await tx.recurringTemplate.findUnique({
          where: { id },
          include: { occurrences: { orderBy: { dueDate: 'desc' }, take: 50 } },
        });
        if (!t || t.kind !== kind || !inBranchScope(scope, t.branchId)) {
          throw new NotFoundException({ code: 'RECURRING_NOT_FOUND' });
        }
        return {
          id: t.id,
          name: t.name,
          frequency: t.frequency,
          startDate: fmt(t.startDate),
          endDate: t.endDate && fmt(t.endDate),
          nextDue: t.nextDue && fmt(t.nextDue),
          paused: t.paused,
          lastError: t.lastError,
          payload: t.payload,
          occurrences: t.occurrences.map((o) => ({
            id: o.id,
            dueDate: fmt(o.dueDate),
            status: o.status,
            docId: o.docId,
          })),
        };
      });
    }

    @Post()
    @HttpCode(201)
    @RequirePermission(opts.write)
    @Scoped()
    async create(@Req() req: AuthzRequest, @Body(new ZodPipe(TemplateBody)) body: Template) {
      requireWrite(kind, req.grants!);
      return this.inTenant(req, (tx) =>
        this.recurring.create(tx, ctxOf(req), scopeOf(req), kind, body),
      );
    }

    @Put(':id')
    @RequirePermission(opts.write)
    @Scoped()
    async replace(
      @Req() req: AuthzRequest,
      @Param('id', uuid()) id: string,
      @Body(new ZodPipe(TemplateBody)) body: Template,
    ) {
      requireWrite(kind, req.grants!);
      await this.inTenant(req, (tx) =>
        this.recurring.replace(tx, ctxOf(req), scopeOf(req), kind, id, body),
      );
      return { id };
    }

    @Delete(':id')
    @HttpCode(204)
    @RequirePermission(opts.write)
    @Scoped()
    async remove(@Req() req: AuthzRequest, @Param('id', uuid()) id: string) {
      requireWrite(kind, req.grants!);
      await this.inTenant(req, (tx) =>
        this.recurring.remove(tx, ctxOf(req), scopeOf(req), kind, id),
      );
    }

    @Post(':id/pause')
    @HttpCode(200)
    @RequirePermission(opts.write)
    @Scoped()
    async pause(@Req() req: AuthzRequest, @Param('id', uuid()) id: string) {
      return this.paused(req, id, true);
    }

    @Post(':id/resume')
    @HttpCode(200)
    @RequirePermission(opts.write)
    @Scoped()
    async resume(@Req() req: AuthzRequest, @Param('id', uuid()) id: string) {
      return this.paused(req, id, false);
    }

    async paused(req: AuthzRequest, id: string, paused: boolean) {
      requireWrite(kind, req.grants!);
      await this.inTenant(req, (tx) =>
        this.recurring.setPaused(tx, ctxOf(req), scopeOf(req), kind, id, paused),
      );
      return { id };
    }

    @Post(':id/generate')
    @HttpCode(200)
    @RequirePermission(opts.write)
    @Scoped()
    async generate(
      @Req() req: AuthzRequest,
      @Param('id', uuid()) id: string,
      @Body(new ZodPipe(DueBody)) body: z.infer<typeof DueBody>,
    ) {
      return this.next(req, id, body.dueDate, false);
    }

    @Post(':id/skip')
    @HttpCode(200)
    @RequirePermission(opts.write)
    @Scoped()
    async skip(
      @Req() req: AuthzRequest,
      @Param('id', uuid()) id: string,
      @Body(new ZodPipe(DueBody)) body: z.infer<typeof DueBody>,
    ) {
      return this.next(req, id, body.dueDate, true);
    }

    async next(req: AuthzRequest, id: string, due: string, skip: boolean) {
      requireWrite(kind, req.grants!);
      return this.inTenant(req, (tx) =>
        this.recurring.handleNext(tx, ctxOf(req), scopeOf(req), kind, id, due, skip),
      );
    }
  }
  // Named for logs and for the test that lists every branch-scoped route.
  Object.defineProperty(RecurringController, 'name', { value: `Recurring:${opts.path}` });
  return RecurringController;
}

async function sourceOf(
  tx: TenantTx,
  tenantId: string,
  kind: Kind,
  scope: BranchScope,
  id: string,
) {
  const unsupported = new ConflictException({ code: 'RECURRING_SOURCE_UNSUPPORTED' });
  const missing = new NotFoundException({ code: 'RECURRING_NOT_FOUND' });
  if (kind === 'sales_invoice') {
    const doc = await tx.salesInvoice.findUnique({
      where: { id },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
    });
    if (!doc || !inBranchScope(scope, doc.branchId)) throw missing;
    if (doc.currency || doc.correctsInvoiceId) throw unsupported;
    return {
      payload: {
        customerId: doc.customerId,
        warehouseId: doc.warehouseId,
        ...(doc.memo ? { memo: doc.memo } : {}),
        lines: doc.lines.map((l) => ({
          itemId: l.itemId,
          ...(l.description ? { description: l.description } : {}),
          discount: (l.grossDiscount ?? l.discount).toFixed(),
          ...(l.grossUnitPrice ? { priceIncludesTax: true as const } : {}),
          taxCodeId: l.taxCodeId,
          // A serial or batch is sold once: it is not repeated.
          ...(l.packUnit
            ? {
                pack: {
                  unit: l.packUnit,
                  factor: l.packFactor!.toFixed(),
                  qty: l.packQty!.toFixed(),
                  unitPrice: (l.grossUnitPrice ?? l.packPrice!).toFixed(),
                },
              }
            : { qty: l.qty.toFixed(), unitPrice: (l.grossUnitPrice ?? l.unitPrice).toFixed() }),
        })),
      },
    };
  }
  const entry = await tx.journalEntry.findUnique({
    where: { id },
    include: { expense: true, lines: { orderBy: { lineNo: 'asc' } } },
  });
  if (!entry) throw missing;
  const { expense, lines } = entry;
  // A template holds no currency or rate: foreign amounts would be read as the company's own.
  const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { baseCurrency: true },
  });
  if (lines.some((l) => l.currency !== baseCurrency)) throw unsupported;
  if (kind === 'expense') {
    if (!expense) throw unsupported;
    // As the voucher was written: the expense first, the cash last.
    const spent = lines[0]!;
    const cash = lines[lines.length - 1]!;
    return {
      payload: {
        branchId: entry.branchId,
        payee: expense.payee,
        expenseAccountId: spent.accountId,
        cashAccountId: cash.accountId,
        total: cash.credit.toFixed(),
        ...(expense.taxCodeId ? { taxCodeId: expense.taxCodeId } : {}),
        ...(spent.costCenterId ? { costCenterId: spent.costCenterId } : {}),
        ...(entry.memo ? { memo: entry.memo } : {}),
      },
    };
  }
  if (expense || entry.sourceType !== 'manual' || lines.some((l) => l.partyId)) throw unsupported;
  return {
    payload: {
      branchId: entry.branchId,
      ...(entry.memo ? { memo: entry.memo } : {}),
      lines: lines.map((l) => ({
        accountId: l.accountId,
        ...(l.debit.isZero() ? { credit: l.credit.toFixed() } : { debit: l.debit.toFixed() }),
        ...(l.costCenterId ? { costCenterId: l.costCenterId } : {}),
        ...(l.description ? { description: l.description } : {}),
      })),
    },
  };
}

type Base = Type<{
  recurring: RecurringService;
  inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T>;
}>;

const JournalRoutes = routes({
  path: 'journal-entries',
  kind: 'journal',
  module: 'accounting',
  view: 'accounting.journal.view',
  write: 'accounting.journal.create',
  branches: false,
}) as Base;

@Controller('recurring/journal-entries')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('accounting')
export class JournalRecurringController extends JournalRoutes {
  constructor(prisma: PrismaService, recurring: RecurringService) {
    super(prisma, recurring);
  }

  /** The branches a new template can be for, for someone who may not open the branches screen. */
  @Get('options')
  @RequirePermission('accounting.journal.create')
  async options(@Req() req: AuthzRequest) {
    return this.inTenant(req, async (tx) => ({
      branches: await tx.branch.findMany({
        where: { isActive: true },
        select: { id: true, nameAr: true, nameEn: true },
        orderBy: { code: 'asc' },
      }),
    }));
  }
}

export const SalesRecurringController = routes({
  path: 'sales-invoices',
  kind: 'sales_invoice',
  module: 'sales',
  view: 'sales.invoices.view',
  write: 'sales.invoices.create',
  branches: true,
});

const ExpenseRoutes = routes({
  path: 'expenses',
  kind: 'expense',
  module: 'accounting',
  view: 'accounting.journal.view',
  write: 'accounting.journal.post',
  branches: false,
}) as Base;

/** An expense voucher has no draft: a due one waits here until a person confirms it. */
@Controller('recurring/expenses')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('accounting')
export class ExpenseRecurringController extends ExpenseRoutes {
  constructor(prisma: PrismaService, recurring: RecurringService) {
    super(prisma, recurring);
  }

  @Post(':id/occurrences/:occurrenceId/confirm')
  @HttpCode(200)
  @RequirePermission('accounting.journal.post')
  async confirm(
    @Req() req: AuthzRequest,
    @Param('id', uuid()) id: string,
    @Param('occurrenceId', uuid()) occurrenceId: string,
    @Body(new ZodPipe(ConfirmBody)) body: z.infer<typeof ConfirmBody>,
  ) {
    return this.inTenant(req, (tx) =>
      this.recurring.confirmExpense(
        tx,
        ctxOf(req),
        req.grants!,
        id,
        occurrenceId,
        body.date,
        body.version,
      ),
    );
  }

  @Post(':id/occurrences/:occurrenceId/skip')
  @HttpCode(200)
  @RequirePermission('accounting.journal.post')
  async skipOccurrence(
    @Req() req: AuthzRequest,
    @Param('id', uuid()) id: string,
    @Param('occurrenceId', uuid()) occurrenceId: string,
  ) {
    requireWrite('expense', req.grants!);
    await this.inTenant(req, (tx) => this.recurring.skipExpense(tx, ctxOf(req), id, occurrenceId));
    return { id: occurrenceId };
  }
}
