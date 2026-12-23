import {
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { AuthedRequest } from '../auth/auth.types.js';
import { SessionGuard } from '../auth/session.guard.js';
import { writeAudit } from '../common/audit.js';
import { PrismaService } from '../database/prisma.service.js';
import { PlatformGuard } from './platform.guard.js';

/** Trova staff enter a company the owner opened to support, to read only. */
@Controller('platform/companies/:id/support-access')
@UseGuards(SessionGuard, PlatformGuard)
export class PlatformAccessController {
  constructor(private readonly prisma: PrismaService) {}

  private async allowedUntil(userId: string, tenantId: string): Promise<Date | null> {
    const row = await this.prisma.forContext({ userId, platform: true }, (tx) =>
      tx.supportAccess.findUnique({ where: { tenantId }, select: { expiresAt: true } }),
    );
    return row && row.expiresAt > new Date() ? row.expiresAt : null;
  }

  @Get()
  async status(@Req() req: AuthedRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return { expiresAt: await this.allowedUntil(req.auth!.userId, id) };
  }

  @Post()
  @HttpCode(200)
  async enter(@Req() req: AuthedRequest, @Param('id', new ParseUUIDPipe()) tenantId: string) {
    const userId = req.auth!.userId;
    // The platform check first: an unknown company answers the same as a closed one.
    if (!(await this.allowedUntil(userId, tenantId))) {
      throw new ForbiddenException({ code: 'SUPPORT_NOT_ALLOWED' });
    }
    return this.prisma.forContext({ tenantId, userId }, async (tx) => {
      // Locked, so an owner ending the access at the same moment is not undone here.
      const [grant] = await tx.$queryRaw<{ expiresAt: Date }[]>`
        SELECT expires_at AS "expiresAt" FROM support_access
         WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`;
      if (!grant || grant.expiresAt <= new Date()) {
        throw new ForbiddenException({ code: 'SUPPORT_NOT_ALLOWED' });
      }
      const expiresAt = grant.expiresAt;
      const key = { tenantId_userId: { tenantId, userId } };
      const mine = await tx.membership.findUnique({
        where: key,
        select: { id: true, expiresAt: true },
      });
      // A real member keeps their own role; this never changes it.
      if (mine && !mine.expiresAt) throw new ConflictException({ code: 'ALREADY_MEMBER' });
      const m = await tx.membership.upsert({
        where: key,
        create: { tenantId, userId, status: 'active', joinedAt: new Date(), expiresAt },
        update: { status: 'active', expiresAt },
        select: { id: true },
      });
      await writeAudit(tx, {
        tenantId,
        actorId: userId,
        action: 'support_access.enter',
        entity: 'support_access',
        entityId: m.id,
        after: { until: expiresAt.toISOString() },
      });
      return { companyId: tenantId, expiresAt };
    });
  }
}
