import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { AuthedRequest } from '../auth/auth.types.js';
import { SessionGuard } from '../auth/session.guard.js';
import { loginName } from '../auth/staff.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { PlatformGuard } from './platform.guard.js';

const ListQuery = z.strictObject({
  search: z.string().trim().max(100).optional(),
  companyId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export interface PlatformUserRow {
  id: string;
  /** The address, or `username@code` for an employee without email. */
  login: string;
  staff: boolean;
  phone: string | null;
  status: 'active' | 'disabled';
  emailVerified: boolean;
  mfaEnabled: boolean;
  createdAt: Date;
  companies: {
    id: string;
    name: string;
    status: 'invited' | 'active' | 'disabled';
    roles: string[];
    /** A time-limited Trova support visit, not a member of the company. */
    support: boolean;
  }[];
}

/** Every account on the platform and the companies it belongs to. Read only. */
@Controller('platform/users')
@UseGuards(SessionGuard, PlatformGuard)
export class PlatformUsersController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async users(
    @Req() req: AuthedRequest,
    @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>,
  ): Promise<PlatformUserRow[]> {
    // Ended support visits are history, not membership.
    const current = { OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] };
    const contains = { contains: q.search ?? '', mode: 'insensitive' as const };
    const rows = await this.prisma.forContext({ userId: req.auth!.userId, platform: true }, (tx) =>
      tx.user.findMany({
        where: {
          AND: [
            q.companyId ? { memberships: { some: { tenantId: q.companyId, ...current } } } : {},
            q.search
              ? {
                  OR: [
                    { email: contains },
                    { phone: contains },
                    {
                      memberships: {
                        some: {
                          ...current,
                          tenant: { OR: [{ legalName: contains }, { tradeName: contains }] },
                        },
                      },
                    },
                  ],
                }
              : {},
          ],
        },
        // Never the password hash or the MFA secret.
        select: {
          id: true,
          email: true,
          phone: true,
          status: true,
          managedByTenantId: true,
          emailVerifiedAt: true,
          mfaEnabledAt: true,
          createdAt: true,
          memberships: {
            where: current,
            orderBy: { createdAt: 'asc' },
            select: {
              tenantId: true,
              status: true,
              expiresAt: true,
              tenant: { select: { legalName: true } },
              roles: { select: { role: { select: { nameAr: true } } } },
            },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: q.limit,
        skip: q.offset,
      }),
    );
    return rows.map((u) => ({
      id: u.id,
      login: loginName(u.email),
      staff: u.managedByTenantId !== null,
      phone: u.phone,
      status: u.status,
      emailVerified: u.emailVerifiedAt !== null,
      mfaEnabled: u.mfaEnabledAt !== null,
      createdAt: u.createdAt,
      companies: u.memberships.map((m) => ({
        id: m.tenantId,
        name: m.tenant.legalName,
        status: m.status,
        roles: [...new Set(m.roles.map((r) => r.role.nameAr))],
        support: m.expiresAt !== null,
      })),
    }));
  }
}
