import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { SessionGuard } from '../auth/session.guard.js';
import { AuthzService } from '../authz/authz.service.js';
import {
  PermissionGuard,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { requireOwnerMfa } from '../authz/owner-mfa.js';
import { writeAudit } from '../common/audit.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';

const GrantBody = z.strictObject({ hours: z.number().int().min(1).max(72) });
const HOUR = 60 * 60 * 1000;

/** The owner lets Trova support read the company for a few hours, and can take it back. */
@Controller('support-access')
@UseGuards(SessionGuard, PermissionGuard)
export class SupportAccessController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authz: AuthzService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  private async ownerOnly(tx: TenantTx, req: AuthzRequest) {
    const g = await this.authz.grants(tx, req.auth!.tenantId!, req.auth!.userId);
    if (!g?.isOwner) throw new ForbiddenException({ code: 'OWNER_ONLY' });
  }

  @Get()
  @RequirePermission('company.settings.view')
  async status(@Req() req: AuthzRequest) {
    const row = await this.inTenant(req, (tx) =>
      tx.supportAccess.findUnique({ where: { tenantId: req.auth!.tenantId! } }),
    );
    return { expiresAt: row && row.expiresAt > new Date() ? row.expiresAt : null };
  }

  @Put()
  @RequirePermission('company.settings.manage')
  async grant(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(GrantBody)) body: z.infer<typeof GrantBody>,
  ) {
    const tenantId = req.auth!.tenantId!;
    const expiresAt = new Date(Date.now() + body.hours * HOUR);
    return this.inTenant(req, async (tx) => {
      await this.ownerOnly(tx, req);
      await requireOwnerMfa(tx, req);
      const data = { expiresAt, grantedBy: req.auth!.userId };
      await tx.supportAccess.upsert({
        where: { tenantId },
        create: { tenantId, ...data },
        update: data,
      });
      // A visit already open ends with the new time, longer or shorter.
      await tx.membership.updateMany({
        where: { expiresAt: { gt: new Date() } },
        data: { expiresAt },
      });
      await this.audit(tx, req, 'support_access.grant', { hours: body.hours });
      return { expiresAt };
    });
  }

  @Delete()
  @RequirePermission('company.settings.manage')
  async revoke(@Req() req: AuthzRequest) {
    const tenantId = req.auth!.tenantId!;
    return this.inTenant(req, async (tx) => {
      await this.ownerOnly(tx, req);
      const now = new Date();
      await tx.supportAccess.updateMany({ where: { tenantId }, data: { expiresAt: now } });
      await tx.membership.updateMany({
        where: { expiresAt: { not: null } },
        data: { expiresAt: now, status: 'disabled' },
      });
      await this.audit(tx, req, 'support_access.revoke', {});
      return { expiresAt: null };
    });
  }

  private audit(tx: TenantTx, req: AuthzRequest, action: string, after: object) {
    return writeAudit(tx, {
      tenantId: req.auth!.tenantId!,
      actorId: req.auth!.userId,
      action,
      entity: 'support_access',
      entityId: req.auth!.tenantId!,
      after,
    });
  }
}
