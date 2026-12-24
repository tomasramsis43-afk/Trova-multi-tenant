import {
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  HttpCode,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { DateOnly } from '../accounting/dates.js';
import { SessionGuard } from '../auth/session.guard.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { AuthzService } from '../authz/authz.service.js';
import { leadScope } from '../crm/scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { ImportService, PAY_COLUMNS, type ImportResult } from './import.service.js';

/** Rows in one file. The web app holds the same numbers (lib/import/fields.ts). */
export const MAX_ROWS = 5000;
export const MAX_OPENING_ROWS = 2000;

const rows = (max: number) =>
  z
    .array(
      z.strictObject({
        row: z.number().int().min(1).max(2_000_000),
        values: z.record(z.string().max(40), z.string().max(1000)),
      }),
    )
    .min(1)
    .max(max)
    .refine((list) => new Set(list.map((r) => r.row)).size === list.length);
const common = {
  dryRun: z.boolean(),
  fileName: z.string().trim().min(1).max(200).optional(),
};
const MasterBody = z.strictObject({
  ...common,
  skipExisting: z.boolean().default(false),
  rows: rows(MAX_ROWS),
});
const AssetsBody = MasterBody.extend({ date: DateOnly });
const OpeningBody = z.strictObject({
  ...common,
  date: DateOnly,
  offsetAccountId: z.string().uuid().optional(),
  rows: rows(MAX_OPENING_ROWS),
});
type Master = z.infer<typeof MasterBody>;
type Assets = z.infer<typeof AssetsBody>;
type Opening = z.infer<typeof OpeningBody>;

/** Thousands of rows in one transaction take longer than Prisma's five seconds. */
const TX = { timeout: 60_000, maxWait: 10_000 };

/**
 * One route per kind of file, each behind the permission that creates the same records by hand.
 * `dryRun` runs every check and writes nothing.
 */
@Controller('imports')
@UseGuards(SessionGuard, PermissionGuard)
export class ImportsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly imports: ImportService,
  ) {}

  private async run(
    req: AuthzRequest,
    fn: (tx: TenantTx, ctx: { tenantId: string; userId: string }) => Promise<ImportResult>,
  ): Promise<ImportResult> {
    const ctx = { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
    try {
      return await this.prisma.forContext(ctx, (tx) => fn(tx, ctx), TX);
    } catch (err) {
      // Someone added one of these codes by hand while the file was being written.
      if ((err as { code?: string }).code === 'P2002') {
        throw new ConflictException({ code: 'IMPORT_CONFLICT' });
      }
      throw err;
    }
  }

  @Post('customers')
  @HttpCode(200)
  @RequireModule('sales')
  @RequirePermission('sales.customers.manage')
  customers(@Req() req: AuthzRequest, @Body(new ZodPipe(MasterBody)) body: Master) {
    return this.run(req, (tx, ctx) => this.imports.customers(tx, ctx, body.rows, body));
  }

  /** Opportunities of the sales pipeline. */
  @Post('leads')
  @HttpCode(200)
  @RequireModule('crm')
  @RequirePermission('crm.leads.manage')
  leads(@Req() req: AuthzRequest, @Body(new ZodPipe(MasterBody)) body: Master) {
    return this.run(req, (tx, ctx) =>
      this.imports.leads(tx, ctx, body.rows, {
        ...body,
        seen: leadScope(req.grants!, ctx.userId),
      }),
    );
  }

  @Post('suppliers')
  @HttpCode(200)
  @RequireModule('purchases')
  @RequirePermission('purchases.suppliers.manage')
  suppliers(@Req() req: AuthzRequest, @Body(new ZodPipe(MasterBody)) body: Master) {
    return this.run(req, (tx, ctx) => this.imports.suppliers(tx, ctx, body.rows, body));
  }

  @Post('items')
  @HttpCode(200)
  @RequireModule('inventory')
  @RequirePermission('inventory.items.manage')
  items(@Req() req: AuthzRequest, @Body(new ZodPipe(MasterBody)) body: Master) {
    return this.run(req, (tx, ctx) => this.imports.items(tx, ctx, body.rows, body));
  }

  /**
   * Employee files take the HR permission. Salary and bank columns are written by hand with the
   * payroll one, so a file holding any of them needs it too.
   */
  @Post('employees')
  @HttpCode(200)
  @RequireModule('hr')
  @RequirePermission('hr.employees.manage')
  employees(@Req() req: AuthzRequest, @Body(new ZodPipe(MasterBody)) body: Master) {
    const pay = body.rows.some((r) => PAY_COLUMNS.some((k) => r.values[k]?.trim()));
    if (pay) {
      if (!req.access!.modules.has('payroll')) {
        throw new ForbiddenException({ code: 'MODULE_DISABLED', module: 'payroll' });
      }
      if (!AuthzService.allows(req.grants!, 'payroll.runs.manage')) {
        throw new ForbiddenException({
          code: 'PERMISSION_DENIED',
          permission: 'payroll.runs.manage',
        });
      }
    }
    return this.run(req, (tx, ctx) => this.imports.employees(tx, ctx, body.rows, body));
  }

  @Post('accounts')
  @HttpCode(200)
  @RequireModule('accounting')
  @RequirePermission('accounting.accounts.manage')
  accounts(@Req() req: AuthzRequest, @Body(new ZodPipe(MasterBody)) body: Master) {
    return this.run(req, (tx, ctx) => this.imports.accounts(tx, ctx, body.rows, body));
  }

  @Post('assets')
  @HttpCode(200)
  @RequireModule('fixed_assets')
  @RequirePermission('fixed_assets.assets.manage')
  assets(@Req() req: AuthzRequest, @Body(new ZodPipe(AssetsBody)) body: Assets) {
    return this.run(req, (tx, ctx) => this.imports.assets(tx, ctx, body.rows, body));
  }

  @Post('opening-stock')
  @HttpCode(200)
  @RequireModule('inventory')
  @RequirePermission('inventory.adjustments.create')
  openingStock(@Req() req: AuthzRequest, @Body(new ZodPipe(OpeningBody)) body: Opening) {
    return this.run(req, (tx, ctx) => this.imports.openingStock(tx, ctx, body.rows, body));
  }

  @Post('opening-balances')
  @HttpCode(200)
  @RequireModule('accounting')
  @RequirePermission('accounting.journal.create')
  openingBalances(@Req() req: AuthzRequest, @Body(new ZodPipe(OpeningBody)) body: Opening) {
    return this.run(req, (tx, ctx) => this.imports.openingBalances(tx, ctx, body.rows, body));
  }
}
