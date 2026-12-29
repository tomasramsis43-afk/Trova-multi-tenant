import {
  Body,
  Controller,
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
import { DateOnly } from '../accounting/dates.js';
import { SessionGuard } from '../auth/session.guard.js';
import {
  PermissionGuard,
  RequireAnyPermission,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { ctxOf, inTenant, may, seesRecords, text, uuid } from './common.js';
import { PayoutsService, type Viewer } from './payouts.service.js';
import { OPERATION_ROLES, SHARE_KINDS } from './shares.js';

const amount = z.string().regex(/^\d{1,12}(\.\d{1,6})?$/);
const RuleBody = z.strictObject({
  kind: z.enum(SHARE_KINDS),
  role: z.enum(OPERATION_ROLES).optional(),
  testId: uuid.optional(),
  procedureId: uuid.optional(),
  mode: z.enum(['percent', 'fixed', 'none']),
  value: amount,
  basis: z.enum(['collected', 'billed']).optional(),
  effectiveFrom: DateOnly,
});
const SettleBody = z.strictObject({
  until: DateOnly,
  amount: z.string().regex(/^-?\d{1,12}(\.\d{1,6})?$/),
  expenseAccountId: uuid,
  payableAccountId: uuid,
});
const EntryBody = z.strictObject({
  requestId: uuid,
  kind: z.enum(['payment', 'bonus', 'deduction', 'opening']),
  amount,
  date: DateOnly,
  note: text(500).optional(),
  accountId: uuid,
  payableAccountId: uuid.optional(),
});
const ReasonBody = z.strictObject({ reason: text(500) });
const PeriodQuery = z.strictObject({ from: DateOnly.optional(), to: DateOnly.optional() });
const UntilQuery = z.strictObject({ until: DateOnly.optional() });

/**
 * Who reads: a manager of payouts, or a doctor, who sees their own only (checked in the
 * service). `records.write` is what the ready doctor role holds.
 */
const READS = ['clinic.payouts.manage', 'clinic.records.write'] as const;

/** Doctors' shares and statements. */
@Controller('clinic/payouts')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('clinic')
export class PayoutsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly payouts: PayoutsService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return inTenant(this.prisma, req, fn);
  }

  private viewer(req: AuthzRequest): Viewer {
    return { manage: may(req, 'clinic.payouts.manage'), names: seesRecords(req) };
  }

  @Get()
  @RequireAnyPermission(...READS)
  list(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.payouts.list(tx, ctxOf(req), this.viewer(req)));
  }

  @Get('settlements/:id')
  @RequireAnyPermission(...READS)
  settlement(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) =>
      this.payouts.settlement(tx, ctxOf(req), id, this.viewer(req)),
    );
  }

  @Post('settlements/:id/reverse')
  @HttpCode(200)
  @RequirePermission('clinic.payouts.manage')
  async reverseSettlement(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ReasonBody)) b: z.infer<typeof ReasonBody>,
  ) {
    await this.inTenant(req, (tx) => this.payouts.reverseSettlement(tx, ctxOf(req), id, b.reason));
    return { ok: true };
  }

  @Post('entries/:id/reverse')
  @HttpCode(200)
  @RequirePermission('clinic.payouts.manage')
  async reverseEntry(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ReasonBody)) b: z.infer<typeof ReasonBody>,
  ) {
    await this.inTenant(req, (tx) => this.payouts.reverseEntry(tx, ctxOf(req), id, b.reason));
    return { ok: true };
  }

  @Get(':id')
  @RequireAnyPermission(...READS)
  statement(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query(new ZodPipe(PeriodQuery)) q: z.infer<typeof PeriodQuery>,
  ) {
    return this.inTenant(req, (tx) =>
      this.payouts.statement(tx, ctxOf(req), id, this.viewer(req), q),
    );
  }

  @Get(':id/preview')
  @RequireAnyPermission(...READS)
  preview(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query(new ZodPipe(UntilQuery)) q: z.infer<typeof UntilQuery>,
  ) {
    return this.inTenant(req, (tx) =>
      this.payouts.preview(tx, ctxOf(req), id, this.viewer(req), q.until),
    );
  }

  @Get(':id/rules')
  @RequireAnyPermission(...READS)
  rules(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.payouts.rules(tx, ctxOf(req), id, this.viewer(req)));
  }

  @Post(':id/rules')
  @HttpCode(201)
  @RequirePermission('clinic.payouts.manage')
  addRule(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(RuleBody)) b: z.infer<typeof RuleBody>,
  ) {
    return this.inTenant(req, (tx) => this.payouts.addRule(tx, ctxOf(req), id, b));
  }

  @Post(':id/settlements')
  @HttpCode(201)
  @RequirePermission('clinic.payouts.manage')
  settle(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(SettleBody)) b: z.infer<typeof SettleBody>,
  ) {
    return this.inTenant(req, (tx) => this.payouts.settle(tx, ctxOf(req), id, b));
  }

  @Post(':id/entries')
  @HttpCode(201)
  @RequirePermission('clinic.payouts.manage')
  addEntry(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(EntryBody)) b: z.infer<typeof EntryBody>,
  ) {
    return this.inTenant(req, (tx) => this.payouts.addEntry(tx, ctxOf(req), id, b));
  }
}
