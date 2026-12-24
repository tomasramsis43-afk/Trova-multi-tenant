import { randomUUID } from 'node:crypto';
import {
  Body,
  Controller,
  ForbiddenException,
  HttpCode,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { SessionGuard } from '../auth/session.guard.js';
import type { AuthedRequest } from '../auth/auth.types.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { OWNER_ROLE, SYSTEM_ROLES } from '../authz/permissions.js';
import { PRESET_ROLES } from '../authz/preset-roles.js';
import { MODULES, MODULE_KEYS, TRIAL_DAYS } from '../billing/modules.js';
import { ensureStarter, STARTER_TX } from './starter.js';

// Country defaults (docs/REQUIREMENTS.md FR-CORE-01). Tax rates live in data, not here.
const COUNTRY_DEFAULTS = {
  SA: { baseCurrency: 'SAR', timezone: 'Asia/Riyadh' },
  EG: { baseCurrency: 'EGP', timezone: 'Africa/Cairo' },
} as const;

const CreateCompanyBody = z.strictObject({
  legalName: z.string().trim().min(2).max(200),
  tradeName: z.string().trim().min(1).max(200).optional(),
  countryCode: z.enum(['SA', 'EG']),
  vatNumber: z.string().trim().max(32).optional(),
  crNumber: z.string().trim().max(32).optional(),
  sector: z.string().trim().max(64).optional(),
  defaultLocale: z.enum(['ar', 'en']).default('ar'),
  // Modules to try during the trial. Default: all of them.
  modules: z
    .array(z.string().refine((k) => MODULE_KEYS.has(k), 'Unknown module'))
    .max(MODULES.length)
    .optional(),
  /** Also make what the first invoice needs (starter.ts). */
  starter: z.boolean().default(false),
});

const SwitchBody = z.strictObject({ companyId: z.string().uuid() });

@Controller()
@UseGuards(SessionGuard)
export class CompaniesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
  ) {}

  /**
   * Onboarding: a verified user creates a company. They become its first active
   * member, a head-office branch is created, and the session switches to it.
   */
  @Post('companies')
  @HttpCode(201)
  async create(
    @Req() req: AuthedRequest,
    @Body(new ZodPipe(CreateCompanyBody)) body: z.infer<typeof CreateCompanyBody>,
  ): Promise<{ id: string }> {
    const { userId, tokenHash } = req.auth!;
    const tenantId = randomUUID();
    const defaults = COUNTRY_DEFAULTS[body.countryCode];
    const { modules = MODULES.map((m) => m.key), starter, ...company } = body;
    const me = await this.prisma.forUser(userId, (tx) =>
      tx.user.findUniqueOrThrow({ where: { id: userId }, select: { managedByTenantId: true } }),
    );
    // An employee account is run by its company's managers, so it can never own another one.
    if (me.managedByTenantId) throw new ForbiddenException({ code: 'STAFF_ACCOUNT' });
    await this.prisma.forContext(
      { tenantId, userId },
      async (tx) => {
        await tx.tenant.create({
          data: { id: tenantId, ...company, ...defaults },
          select: { id: true },
        });
        await tx.branch.create({
          data: { tenantId, code: 'HQ', nameAr: 'المركز الرئيسي', nameEn: 'Head office' },
          select: { id: true },
        });
        await tx.subscription.create({
          data: {
            tenantId,
            status: 'trialing',
            trialEndsAt: new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000),
          },
          select: { id: true },
        });
        await tx.tenantModule.createMany({
          data: [...new Set(modules)].map((moduleKey) => ({ tenantId, moduleKey })),
        });
        const membership = await tx.membership.create({
          data: { tenantId, userId, status: 'active', joinedAt: new Date() },
          select: { id: true },
        });
        // Two inserts for all roles, to stay well inside the transaction's time limit.
        // The list order is kept by giving each role its own millisecond.
        const now = Date.now();
        const starting = [
          ...SYSTEM_ROLES.map((r) => ({ ...r, isSystem: true })),
          ...PRESET_ROLES.map((r) => ({ ...r, isSystem: false })),
        ].map((r, i) => ({ ...r, id: randomUUID(), createdAt: new Date(now + i) }));
        await tx.role.createMany({
          data: starting.map(({ id, key, nameAr, nameEn, isSystem, createdAt }) => ({
            id,
            tenantId,
            key,
            nameAr,
            nameEn,
            isSystem,
            createdAt,
          })),
        });
        await tx.rolePermission.createMany({
          data: starting.flatMap((r) =>
            r.permissions.map((permissionKey) => ({ tenantId, roleId: r.id, permissionKey })),
          ),
        });
        const ownerRoleId = starting.find((r) => r.key === OWNER_ROLE)!.id;
        await tx.membershipRole.create({
          data: { tenantId, membershipId: membership.id, roleId: ownerRoleId, scopeType: 'tenant' },
          select: { id: true },
        });
        await tx.auditLog.create({
          data: {
            tenantId,
            actorId: userId,
            actorType: 'user',
            action: 'company.create',
            entity: 'tenant',
            entityId: tenantId,
          },
          select: { id: true },
        });
        // In the same transaction: a company is never left half set up.
        if (starter) await ensureStarter(tx, { tenantId, userId });
      },
      STARTER_TX,
    );
    await this.auth.setActiveTenant(tokenHash, tenantId);
    return { id: tenantId };
  }

  /** Switch the active company. Only to one where the user is an active member. */
  @Post('session/company')
  @HttpCode(200)
  async switchCompany(
    @Req() req: AuthedRequest,
    @Body(new ZodPipe(SwitchBody)) body: z.infer<typeof SwitchBody>,
  ): Promise<{ activeCompanyId: string }> {
    if (!(await this.auth.setActiveTenant(req.auth!.tokenHash, body.companyId))) {
      // Same answer whether the company does not exist or the user is not a member.
      throw new ForbiddenException({ code: 'NOT_A_MEMBER' });
    }
    return { activeCompanyId: body.companyId };
  }
}
