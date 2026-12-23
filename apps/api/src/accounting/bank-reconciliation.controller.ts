import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { SessionGuard } from '../auth/session.guard.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { BankReconciliationService } from './bank-reconciliation.service.js';
import { DateOnly } from './dates.js';

// Cells as they were in the file; the service reads and checks them.
const cell = z.string().max(1000).optional();
const ImportBody = z.strictObject({
  accountId: z.string().uuid(),
  fileName: z.string().trim().min(1).max(255),
  closingBalance: z.string().trim().min(1).max(40),
  /** For files that write money out as a positive amount. */
  flipSign: z.boolean().default(false),
  rows: z
    .array(
      z.strictObject({
        row: z.number().int().min(1),
        date: cell,
        description: cell,
        amount: cell,
        debit: cell,
        credit: cell,
      }),
    )
    .min(1)
    .max(5000),
});
const WorkspaceQuery = z.strictObject({
  accountId: z.string().uuid(),
  asOf: DateOnly.optional(),
  /** Days either side of a statement line in which a suggestion may fall. */
  window: z.coerce.number().int().min(0).max(60).default(5),
});
const MatchBody = z.strictObject({
  journalLineIds: z.array(z.string().uuid()).min(1).max(100),
});
const IgnoreBody = z.strictObject({ reason: z.string().trim().min(1).max(300) });

const ctxOf = (req: AuthzRequest) => ({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId });

/** Thousands of lines in one transaction can take longer than Prisma's five seconds. */
const IMPORT_TX = { timeout: 60_000, maxWait: 10_000 };

/** Bank reconciliation. Permissions are the journal's own; nothing here writes to the books. */
@Controller('accounting/bank-reconciliation')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('accounting')
export class BankReconciliationController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly service: BankReconciliationService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext(ctxOf(req), fn);
  }

  @Get('accounts')
  @RequirePermission('accounting.journal.view')
  accounts(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.service.accounts(tx, req.auth!.tenantId!));
  }

  @Get()
  @RequirePermission('accounting.journal.view')
  workspace(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(WorkspaceQuery)) q: z.infer<typeof WorkspaceQuery>,
  ) {
    return this.inTenant(req, (tx) => this.service.workspace(tx, req.auth!.tenantId!, q));
  }

  @Post('statements')
  @RequirePermission('accounting.journal.post')
  import(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(ImportBody)) body: z.infer<typeof ImportBody>,
  ) {
    return this.prisma.forContext(
      ctxOf(req),
      (tx) => this.service.import(tx, ctxOf(req), body),
      IMPORT_TX,
    );
  }

  @Delete('statements/:id')
  @HttpCode(204)
  @RequirePermission('accounting.journal.post')
  async remove(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.inTenant(req, (tx) => this.service.removeStatement(tx, ctxOf(req), id));
  }

  @Post('lines/:id/match')
  @HttpCode(200)
  @RequirePermission('accounting.journal.post')
  async match(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(MatchBody)) body: z.infer<typeof MatchBody>,
  ) {
    await this.inTenant(req, (tx) => this.service.match(tx, ctxOf(req), id, body.journalLineIds));
    return { id, matched: true };
  }

  @Delete('lines/:id/match')
  @HttpCode(204)
  @RequirePermission('accounting.journal.post')
  async unmatch(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.inTenant(req, (tx) => this.service.unmatch(tx, ctxOf(req), id));
  }

  @Post('lines/:id/ignore')
  @HttpCode(200)
  @RequirePermission('accounting.journal.post')
  async ignore(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(IgnoreBody)) body: z.infer<typeof IgnoreBody>,
  ) {
    await this.inTenant(req, (tx) => this.service.ignore(tx, ctxOf(req), id, body.reason));
    return { id, ignored: true };
  }

  @Delete('lines/:id/ignore')
  @HttpCode(204)
  @RequirePermission('accounting.journal.post')
  async restore(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.inTenant(req, (tx) => this.service.ignore(tx, ctxOf(req), id, null));
  }
}
