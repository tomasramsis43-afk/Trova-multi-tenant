import { BadRequestException, Body, Controller, Get, Put, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { SessionGuard } from '../auth/session.guard.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { writeAudit } from '../common/audit.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';

const SettingsBody = z.strictObject({ expenseAccountId: z.string().uuid() });

@Controller('purchases/settings')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('purchases')
export class PurchaseSettingsController {
  constructor(private readonly prisma: PrismaService) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  @Get()
  @RequirePermission('purchases.settings.manage')
  async get(@Req() req: AuthzRequest) {
    const row = await this.inTenant(req, (tx) =>
      tx.purchaseSettings.findUnique({
        where: { tenantId: req.auth!.tenantId! },
        select: { expenseAccountId: true },
      }),
    );
    return row ?? { expenseAccountId: null };
  }

  @Put()
  @RequirePermission('purchases.settings.manage')
  async put(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SettingsBody)) body: z.infer<typeof SettingsBody>,
  ) {
    const tenantId = req.auth!.tenantId!;
    return this.inTenant(req, async (tx) => {
      const account = await tx.account.findFirst({
        where: {
          id: body.expenseAccountId,
          type: 'expense',
          isPostable: true,
          isActive: true,
          controlKind: null,
        },
        select: { id: true },
      });
      if (!account) throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
      await tx.purchaseSettings.upsert({
        where: { tenantId },
        create: { tenantId, ...body },
        update: body,
      });
      await writeAudit(tx, {
        tenantId,
        actorId: req.auth!.userId,
        action: 'purchases.settings.update',
        entity: 'purchase_settings',
        entityId: tenantId,
        after: body,
      });
      return body;
    });
  }
}
