import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { z } from 'zod';
import { SessionGuard } from '../auth/session.guard.js';
import {
  PermissionGuard,
  RequireModule,
  RequireAnyPermission,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { companyDay } from '../clinic/common.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { commissionAccounts, CommissionsService } from './commissions.service.js';

const Month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const percent = z
  .string()
  .regex(/^\d{1,3}(\.\d{1,3})?$/)
  .refine((v) => Number(v) <= 100);
const money = z.string().regex(/^\d{1,12}(\.\d{1,3})?$/);
const PlanBody = z.strictObject({
  salesPercent: percent,
  collectPercent: percent,
  target: money.refine((v) => Number(v) > 0).nullable(),
  overPercent: percent,
});
const ApproveBody = z.strictObject({
  salespersonId: z.uuid(),
  month: Month,
  amount: money,
  expenseAccountId: z.uuid(),
  payableAccountId: z.uuid(),
});

@Controller('sales/commissions')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('sales')
export class CommissionsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly commissions: CommissionsService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  private ctx(req: AuthzRequest) {
    return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
  }

  @Get()
  @RequireAnyPermission('sales.settings.manage', 'accounting.journal.post')
  report(@Req() req: AuthzRequest, @Query('month', new ZodPipe(Month)) month: string) {
    return this.inTenant(req, async (tx) => {
      const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
        where: { id: req.auth!.tenantId! },
        select: { baseCurrency: true },
      });
      return {
        rows: await this.commissions.report(tx, req.auth!.tenantId!, month),
        accounts: await commissionAccounts(tx, baseCurrency),
      };
    });
  }

  @Put('plans/:salespersonId')
  @RequirePermission('sales.settings.manage')
  plan(
    @Req() req: AuthzRequest,
    @Param('salespersonId', new ParseUUIDPipe()) salespersonId: string,
    @Body(new ZodPipe(PlanBody)) body: z.infer<typeof PlanBody>,
  ) {
    return this.inTenant(req, (tx) =>
      this.commissions.setPlan(tx, this.ctx(req), salespersonId, body),
    );
  }

  /** It posts a journal entry, so it takes the right to post one. */
  @Post('approve')
  @HttpCode(201)
  @RequirePermission('accounting.journal.post')
  approve(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(ApproveBody)) body: z.infer<typeof ApproveBody>,
  ) {
    return this.inTenant(req, async (tx) =>
      this.commissions.approve(tx, this.ctx(req), body, await companyDay(tx, req.auth!.tenantId!)),
    );
  }
}
