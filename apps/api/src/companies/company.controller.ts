import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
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
import { AddressFields } from '../common/address.js';
import { applyPlanModules } from '../billing/apply-plan.js';
import { writeAudit } from '../common/audit.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { ensureStarter, STARTER_TX, type StarterResult } from './starter.js';
import { loginName } from '../auth/staff.js';

const CompanyPatch = z
  .strictObject({
    legalName: z.string().trim().min(2).max(200),
    tradeName: z.string().trim().min(1).max(200).nullable(),
    vatNumber: z.string().trim().max(32).nullable(),
    crNumber: z.string().trim().max(32).nullable(),
    sector: z.string().trim().max(64).nullable(),
    logo: z
      .string()
      .max(90_000)
      .regex(/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/)
      .nullable(),
    defaultLocale: z.enum(['ar', 'en']),
    ...AddressFields,
  })
  .partial()
  .refine((b) => Object.keys(b).length > 0, 'Nothing to change');

const BranchBody = z.strictObject({
  code: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{1,20}$/),
  nameAr: z.string().trim().min(1).max(120),
  nameEn: z.string().trim().min(1).max(120),
});
const BranchPatch = z.strictObject({
  version: z.number().int().min(1),
  nameAr: z.string().trim().min(1).max(120).optional(),
  nameEn: z.string().trim().min(1).max(120).optional(),
  isActive: z.boolean().optional(),
});

const AuditQuery = z.strictObject({
  entity: z.string().max(64).optional(),
  entityId: z.string().max(64).optional(),
  action: z.string().max(64).optional(),
  actorId: z.string().uuid().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().max(200).optional(),
});

const COMPANY_SELECT = {
  id: true,
  legalName: true,
  tradeName: true,
  countryCode: true,
  baseCurrency: true,
  timezone: true,
  defaultLocale: true,
  vatNumber: true,
  crNumber: true,
  sector: true,
  logo: true,
  street: true,
  buildingNo: true,
  district: true,
  city: true,
  postalCode: true,
  createdAt: true,
} as const;

export interface CompanyView {
  id: string;
  legalName: string;
  tradeName: string | null;
  countryCode: string;
  baseCurrency: string;
  timezone: string;
  defaultLocale: string;
  vatNumber: string | null;
  crNumber: string | null;
  sector: string | null;
  street: string | null;
  buildingNo: string | null;
  district: string | null;
  city: string | null;
  postalCode: string | null;
  createdAt: Date;
  logo: string | null;
}

export interface BranchView {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  isActive: boolean;
  version: number;
}

export interface AuditRow {
  id: string;
  at: Date;
  action: string;
  entity: string;
  entityId: string | null;
  actorId: string | null;
  actorEmail: string | null;
  before: unknown;
  after: unknown;
}

const BRANCH_SELECT = {
  id: true,
  code: true,
  nameAr: true,
  nameEn: true,
  isActive: true,
  version: true,
} as const;

function encodeCursor(at: Date, id: string): string {
  return Buffer.from(`${at.toISOString()}|${id}`, 'utf8').toString('base64url');
}

function decodeCursor(c: string): { at: Date; id: string } {
  const [at, id] = Buffer.from(c, 'base64url').toString('utf8').split('|');
  const date = new Date(at ?? '');
  if (!id || Number.isNaN(date.getTime())) throw new BadRequestException({ code: 'BAD_CURSOR' });
  return { at: date, id };
}

/**
 * Company settings, branches and the audit log (docs/REQUIREMENTS.md FR-CORE).
 * Country, currency and time zone are fixed at creation: they drive tax and posting rules.
 */
@Controller()
@UseGuards(SessionGuard, PermissionGuard)
export class CompanyController {
  constructor(private readonly prisma: PrismaService) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  @Get('company')
  @RequirePermission('company.settings.view')
  async company(@Req() req: AuthzRequest): Promise<CompanyView> {
    return this.inTenant(req, (tx) =>
      tx.tenant.findUniqueOrThrow({ where: { id: req.auth!.tenantId! }, select: COMPANY_SELECT }),
    );
  }

  @Patch('company')
  @RequirePermission('company.settings.manage')
  async updateCompany(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(CompanyPatch)) body: z.infer<typeof CompanyPatch>,
  ): Promise<CompanyView> {
    const tenantId = req.auth!.tenantId!;
    return this.inTenant(req, async (tx) => {
      const before = await tx.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: COMPANY_SELECT,
      });
      const after = await tx.tenant.update({
        where: { id: tenantId },
        data: body,
        select: COMPANY_SELECT,
      });
      // On a paid plan the company cannot switch apps itself: a new line of business brings its own.
      if (after.sector !== before.sector) {
        const sub = await tx.subscription.findUnique({
          where: { tenantId },
          select: { status: true, planId: true },
        });
        const plan =
          sub?.status !== 'trialing' && sub?.planId
            ? await tx.plan.findUnique({ where: { id: sub.planId }, select: { modules: true } })
            : null;
        if (plan) await applyPlanModules(tx, tenantId, plan.modules);
      }
      const keys = Object.keys(body) as (keyof typeof body)[];
      await writeAudit(tx, {
        tenantId,
        actorId: req.auth!.userId,
        action: 'company.update',
        entity: 'tenant',
        entityId: tenantId,
        // The picture itself would bloat the log: record only that it changed.
        before: Object.fromEntries(keys.map((k) => [k, k === 'logo' ? !!before[k] : before[k]])),
        after: Object.fromEntries(keys.map((k) => [k, k === 'logo' ? !!after[k] : after[k]])),
      });
      return after;
    });
  }

  /** For a company opened without the starter: fills only what is missing. */
  @Post('company/starter')
  @HttpCode(200)
  @RequirePermission('accounting.accounts.manage')
  async starter(@Req() req: AuthzRequest): Promise<StarterResult> {
    // It writes across apps, so it takes the right to each of them, company-wide.
    for (const permission of [
      'sales.settings.manage',
      'inventory.items.manage',
      'inventory.warehouses.manage',
    ]) {
      if (!AuthzService.allows(req.grants!, permission)) {
        throw new ForbiddenException({ code: 'PERMISSION_DENIED', permission });
      }
    }
    const ctx = { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
    const mayAddCustomer = AuthzService.allows(req.grants!, 'sales.customers.manage');
    const maySetUpProduction = AuthzService.allows(req.grants!, 'manufacturing.settings.manage');
    const maySetUpMaintenance = AuthzService.allows(req.grants!, 'maintenance.settings.manage');
    const maySetUpPos = AuthzService.allows(req.grants!, 'pos.devices.manage');
    const may = { mayAddCustomer, maySetUpProduction, maySetUpMaintenance, maySetUpPos };
    return this.prisma.forContext(ctx, (tx) => ensureStarter(tx, ctx, may), STARTER_TX);
  }

  // ---------- branches ----------

  @Get('branches')
  @RequirePermission('branches.view')
  async branches(@Req() req: AuthzRequest): Promise<BranchView[]> {
    return this.inTenant(req, (tx) =>
      tx.branch.findMany({ select: BRANCH_SELECT, orderBy: { createdAt: 'asc' } }),
    );
  }

  @Post('branches')
  @HttpCode(201)
  @RequirePermission('branches.manage')
  async createBranch(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(BranchBody)) body: z.infer<typeof BranchBody>,
  ): Promise<BranchView> {
    const tenantId = req.auth!.tenantId!;
    try {
      return await this.inTenant(req, async (tx) => {
        const b = await tx.branch.create({
          data: { tenantId, ...body, code: body.code.toUpperCase() },
          select: BRANCH_SELECT,
        });
        await writeAudit(tx, {
          tenantId,
          actorId: req.auth!.userId,
          action: 'branch.create',
          entity: 'branch',
          entityId: b.id,
          after: { code: b.code, nameAr: b.nameAr, nameEn: b.nameEn },
        });
        return b;
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        throw new ConflictException({ code: 'BRANCH_CODE_TAKEN' });
      }
      throw err;
    }
  }

  /** Optimistic locking: send the version you read; a stale one gets 409. */
  @Patch('branches/:id')
  @RequirePermission('branches.manage')
  async updateBranch(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(BranchPatch)) body: z.infer<typeof BranchPatch>,
  ): Promise<BranchView> {
    const tenantId = req.auth!.tenantId!;
    const { version, ...changes } = body;
    return this.inTenant(req, async (tx) => {
      const current = await tx.branch.findUnique({ where: { id }, select: BRANCH_SELECT });
      if (!current) throw new NotFoundException({ code: 'BRANCH_NOT_FOUND' });
      if (current.version !== version) {
        throw new ConflictException({ code: 'VERSION_CONFLICT', current: current.version });
      }
      if (changes.isActive === false && current.isActive) {
        const active = await tx.branch.count({ where: { isActive: true } });
        if (active <= 1) throw new ConflictException({ code: 'LAST_ACTIVE_BRANCH' });
      }
      const res = await tx.branch.updateMany({
        where: { id, version },
        data: { ...changes, version: { increment: 1 } },
      });
      if (res.count === 0) throw new ConflictException({ code: 'VERSION_CONFLICT' });
      const after = await tx.branch.findUniqueOrThrow({ where: { id }, select: BRANCH_SELECT });
      await writeAudit(tx, {
        tenantId,
        actorId: req.auth!.userId,
        action: 'branch.update',
        entity: 'branch',
        entityId: id,
        before: { nameAr: current.nameAr, nameEn: current.nameEn, isActive: current.isActive },
        after: { nameAr: after.nameAr, nameEn: after.nameEn, isActive: after.isActive },
      });
      return after;
    });
  }

  // ---------- audit log ----------

  @Get('audit-log')
  @RequirePermission('audit.view')
  async auditLog(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(AuditQuery)) q: z.infer<typeof AuditQuery>,
  ): Promise<{ items: AuditRow[]; nextCursor: string | null }> {
    const after = q.cursor ? decodeCursor(q.cursor) : null;
    return this.inTenant(req, async (tx) => {
      const rows = await tx.auditLog.findMany({
        where: {
          ...(q.entity ? { entity: q.entity } : {}),
          ...(q.entityId ? { entityId: q.entityId } : {}),
          ...(q.action ? { action: q.action } : {}),
          ...(q.actorId ? { actorId: q.actorId } : {}),
          ...(q.from || q.to
            ? { at: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lt: q.to } : {}) } }
            : {}),
          ...(after
            ? { OR: [{ at: { lt: after.at } }, { at: after.at, id: { lt: after.id } }] }
            : {}),
        },
        select: {
          id: true,
          at: true,
          action: true,
          entity: true,
          entityId: true,
          actorId: true,
          before: true,
          after: true,
        },
        orderBy: [{ at: 'desc' }, { id: 'desc' }],
        take: q.limit + 1,
      });
      const page = rows.slice(0, q.limit);
      const actorIds = [...new Set(page.flatMap((r) => (r.actorId ? [r.actorId] : [])))];
      const actors = actorIds.length
        ? await tx.user.findMany({
            where: { id: { in: actorIds } },
            select: { id: true, email: true },
          })
        : [];
      const emails = new Map(actors.map((a) => [a.id, loginName(a.email)]));
      const last = page[page.length - 1];
      return {
        items: page.map((r) => ({
          ...r,
          actorEmail: r.actorId ? (emails.get(r.actorId) ?? null) : null,
        })),
        nextCursor: rows.length > q.limit && last ? encodeCursor(last.at, last.id) : null,
      };
    });
  }
}
