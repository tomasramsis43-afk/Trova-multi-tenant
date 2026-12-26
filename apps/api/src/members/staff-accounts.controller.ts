import { randomUUID } from 'node:crypto';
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
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { Prisma, TenantTx } from '@trova/db';
import { AuthService } from '../auth/auth.service.js';
import { PasswordService } from '../auth/password.service.js';
import { SessionGuard } from '../auth/session.guard.js';
import { staffEmail } from '../auth/staff.js';
import {
  PermissionGuard,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { requireOwnerMfa } from '../authz/owner-mfa.js';
import { OWNER_ROLE } from '../authz/permissions.js';
import { writeAudit } from '../common/audit.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';

const Code = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9-]{2,29}$/);
const Username = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9._-]{2,30}$/);
const Password = z.string().min(10).max(200);

const common = {
  code: Code.optional(),
  username: Username,
  password: Password,
  roleId: z.string().uuid(),
};
const CreateBody = z.discriminatedUnion('scopeType', [
  z.strictObject({ ...common, scopeType: z.literal('tenant') }),
  z.strictObject({ ...common, scopeType: z.literal('branch'), scopeId: z.string().uuid() }),
]);
const ResetBody = z.strictObject({ password: Password, resetMfa: z.boolean().default(false) });

const HOUR = 60 * 60 * 1000;

/**
 * Employee accounts without an email (company code + username). Only the company owner creates
 * them, sets their passwords and switches them back on: whoever knows an account's password can
 * act as it, including approving what it may approve.
 */
@Controller()
@UseGuards(SessionGuard, PermissionGuard)
export class StaffAccountsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly passwords: PasswordService,
    private readonly limiter: RateLimiter,
  ) {}

  /** The company's sign-in code, or null until the first employee account is made. */
  @Get('staff-accounts/code')
  @RequirePermission('members.view')
  async code(@Req() req: AuthzRequest): Promise<{ code: string | null }> {
    const tenant = await this.inTenant(req, (tx) =>
      tx.tenant.findUniqueOrThrow({
        where: { id: req.auth!.tenantId! },
        select: { loginCode: true },
      }),
    );
    return { code: tenant.loginCode };
  }

  @Post('staff-accounts')
  @HttpCode(201)
  @RequirePermission('members.invite')
  async create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(CreateBody)) body: z.infer<typeof CreateBody>,
  ): Promise<{ id: string; code: string; username: string }> {
    this.ownerOnly(req);
    const tenantId = req.auth!.tenantId!;
    this.limiter.hit(`staff-create:${tenantId}`, 50, HOUR);
    const passwordHash = await this.passwords.hash(body.password);
    const scope =
      body.scopeType === 'branch'
        ? { scopeType: 'branch' as const, scopeId: body.scopeId }
        : { scopeType: 'tenant' as const, scopeId: null };
    try {
      return await this.inTenant(req, async (tx) => {
        await requireOwnerMfa(tx, req);
        const role = await tx.role.findUnique({
          where: { id: body.roleId },
          select: { key: true },
        });
        if (!role) throw new BadRequestException({ code: 'ROLE_NOT_FOUND' });
        if (role.key === OWNER_ROLE) throw new BadRequestException({ code: 'OWNER_NEEDS_EMAIL' });
        if (body.scopeType === 'branch') {
          const branch = await tx.branch.count({ where: { id: body.scopeId } });
          if (!branch) throw new BadRequestException({ code: 'BRANCH_NOT_FOUND' });
        }
        await this.checkUserLimit(tx, tenantId);
        const code = await this.loginCode(tx, req, body.code);
        const userId = randomUUID();
        // createMany: the row is invisible to this company until its membership exists.
        await tx.user.createMany({
          data: [
            {
              id: userId,
              email: staffEmail(code, body.username),
              passwordHash,
              emailVerifiedAt: new Date(),
              managedByTenantId: tenantId,
              mustChangePassword: true,
            },
          ],
        });
        const member = await tx.membership.create({
          data: { tenantId, userId, status: 'active', joinedAt: new Date() },
          select: { id: true },
        });
        await tx.membershipRole.create({
          data: { tenantId, membershipId: member.id, roleId: body.roleId, ...scope },
          select: { id: true },
        });
        await this.audit(tx, req, 'staff.create', member.id, {
          username: body.username,
          roleId: body.roleId,
          ...scope,
        });
        return { id: member.id, code, username: body.username };
      });
    } catch (err) {
      const e = err as { code?: string; meta?: unknown };
      if (e.code === 'P2002') {
        // Either the company code (globally unique) or the username within the company.
        throw new ConflictException({
          code: /login_?code/i.test(JSON.stringify(e.meta)) ? 'LOGIN_CODE_TAKEN' : 'USERNAME_TAKEN',
        });
      }
      throw err;
    }
  }

  /** A new temporary password. The employee is signed out everywhere and must change it. */
  @Post('members/:id/reset-password')
  @HttpCode(200)
  @RequirePermission('members.manage')
  async resetPassword(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ResetBody)) body: z.infer<typeof ResetBody>,
  ): Promise<{ id: string }> {
    this.ownerOnly(req);
    this.limiter.hit(`staff-reset:${req.auth!.userId}`, 30, HOUR);
    const passwordHash = await this.passwords.hash(body.password);
    const userId = await this.inTenant(req, async (tx) => {
      await requireOwnerMfa(tx, req);
      const member = await this.managedMember(tx, req, id);
      await tx.user.update({
        where: { id: member.userId },
        data: {
          passwordHash,
          mustChangePassword: true,
          mfaAtLogin: true,
          ...(body.resetMfa ? { mfaEnabledAt: null, mfaSecretEnc: null, mfaLastStep: null } : {}),
        },
        select: { id: true },
      });
      await this.audit(tx, req, 'staff.password.reset', id, { resetMfa: body.resetMfa });
      return member.userId;
    });
    await this.auth.revokeAllSessions(userId);
    if (body.resetMfa) {
      await this.prisma.forUser(userId, (tx) => tx.mfaBackupCode.deleteMany({ where: { userId } }));
    }
    return { id };
  }

  @Post('members/:id/enable')
  @HttpCode(200)
  @RequirePermission('members.manage')
  async enable(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    this.ownerOnly(req);
    const tenantId = req.auth!.tenantId!;
    const userId = await this.inTenant(req, async (tx) => {
      await requireOwnerMfa(tx, req);
      const member = await this.managedMember(tx, req, id);
      if (member.status === 'active') return member.userId;
      await this.checkUserLimit(tx, tenantId);
      await tx.membership.update({
        where: { id },
        data: { status: 'active' },
        select: { id: true },
      });
      await this.audit(tx, req, 'member.enable', id);
      return member.userId;
    });
    // Nothing signed in before the account was switched off comes back to life.
    await this.auth.revokeAllSessions(userId);
    return { id, status: 'active' };
  }

  private ownerOnly(req: AuthzRequest): void {
    if (!req.grants!.isOwner) throw new ForbiddenException({ code: 'ONLY_OWNER_MANAGES_STAFF' });
  }

  private async managedMember(tx: TenantTx, req: AuthzRequest, id: string) {
    const member = await tx.membership.findUnique({
      where: { id },
      select: { status: true, userId: true, user: { select: { managedByTenantId: true } } },
    });
    if (!member) throw new NotFoundException({ code: 'MEMBER_NOT_FOUND' });
    if (member.user.managedByTenantId !== req.auth!.tenantId) {
      throw new ForbiddenException({ code: 'NOT_A_STAFF_ACCOUNT' });
    }
    return member;
  }

  /** The company's code, choosing it on the first account. */
  private async loginCode(tx: TenantTx, req: AuthzRequest, wanted?: string): Promise<string> {
    const id = req.auth!.tenantId!;
    const read = async () =>
      (await tx.tenant.findUniqueOrThrow({ where: { id }, select: { loginCode: true } })).loginCode;
    const current = await read();
    if (current) return current;
    if (!wanted) throw new BadRequestException({ code: 'LOGIN_CODE_REQUIRED' });
    // Only the first of two at once sets it; the other takes what was set.
    const set = await tx.tenant.updateMany({
      where: { id, loginCode: null },
      data: { loginCode: wanted },
    });
    if (!set.count) return (await read())!;
    await this.audit(tx, req, 'company.login_code.set', id, { code: wanted }, 'tenant');
    return wanted;
  }

  private async checkUserLimit(tx: TenantTx, tenantId: string): Promise<void> {
    // Two creations at once queue here, so the second one counts the first.
    await tx.$executeRaw`SELECT 1 FROM subscriptions WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`;
    const sub = await tx.subscription.findUnique({
      where: { tenantId },
      select: { userLimit: true },
    });
    if (sub?.userLimit == null) return;
    const [active, pending] = await Promise.all([
      tx.membership.count({ where: { status: 'active', expiresAt: null } }),
      tx.invitation.count({
        where: { acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
      }),
    ]);
    if (active + pending >= sub.userLimit) {
      throw new ConflictException({ code: 'USER_LIMIT_REACHED', limit: sub.userLimit });
    }
  }

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  private audit(
    tx: TenantTx,
    req: AuthzRequest,
    action: string,
    entityId: string,
    after?: Prisma.InputJsonValue,
    entity = 'membership',
  ) {
    const { tenantId, userId } = req.auth!;
    return writeAudit(tx, {
      tenantId: tenantId!,
      actorId: userId,
      action,
      entity,
      entityId,
      ...(after === undefined ? {} : { after }),
    });
  }
}
