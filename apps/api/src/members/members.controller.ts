import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Logger,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { AuthService } from '../auth/auth.service.js';
import { SessionGuard } from '../auth/session.guard.js';
import { isReservedEmail, loginName } from '../auth/staff.js';
import { AuthzService } from '../authz/authz.service.js';
import {
  PermissionGuard,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { requireOwnerMfa } from '../authz/owner-mfa.js';
import { OWNER_ROLE, PERMISSIONS, PERMISSION_KEYS } from '../authz/permissions.js';
import { PRESET_ROLES } from '../authz/preset-roles.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { hashToken, newToken } from '../common/tokens.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { Mailer } from '../mail/mailer.js';
import { invitationMail, userLocale, type Locale } from '../mail/texts.js';
import { NotifyService } from '../notifications/notify.service.js';

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const scoped = <T extends z.ZodRawShape>(shape: T) =>
  z.discriminatedUnion('scopeType', [
    z.strictObject({ ...shape, scopeType: z.literal('tenant') }),
    z.strictObject({ ...shape, scopeType: z.literal('branch'), scopeId: z.string().uuid() }),
  ]);

const RoleBody = z.strictObject({
  key: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/),
  nameAr: z.string().trim().min(1).max(80),
  nameEn: z.string().trim().min(1).max(80),
  permissions: z.array(z.string()).max(500),
});
const RolePatch = RoleBody.omit({ key: true }).partial();

const AssignBody = z.strictObject({
  roles: z
    .array(scoped({ roleId: z.string().uuid() }))
    .min(1)
    .max(50),
});

const InviteBody = scoped({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email()
    .max(254)
    .refine((e) => !isReservedEmail(e), 'Reserved address'),
  roleId: z.string().uuid(),
});
const AcceptBody = z.strictObject({ token: z.string().min(20).max(200) });

interface MemberView {
  id: string;
  userId: string;
  email: string;
  status: string;
  joinedAt: Date | null;
  /** An employee account without email, run by this company. */
  staff: boolean;
  /** A Trova support visit, not an employee of the company. */
  support: boolean;
  roles: { roleId: string; roleKey: string; scopeType: string; scopeId: string | null }[];
}

interface InvitationView {
  id: string;
  email: string;
  roleId: string;
  scopeType: string;
  scopeId: string | null;
  expiresAt: Date;
  createdAt: Date;
}

type ScopeIn = { scopeType: 'tenant' } | { scopeType: 'branch'; scopeId: string };

function scopeOf(s: ScopeIn): { scopeType: 'tenant' | 'branch'; scopeId: string | null } {
  return s.scopeType === 'branch'
    ? { scopeType: 'branch', scopeId: s.scopeId }
    : { scopeType: 'tenant', scopeId: null };
}

@Controller()
@UseGuards(SessionGuard)
export class MembersController {
  private readonly log = new Logger('MembersController');

  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly mailer: Mailer,
    private readonly limiter: RateLimiter,
    @Inject(ENV) private readonly env: Env,
    private readonly notifier: NotifyService,
  ) {}

  // ---------- permissions and roles ----------

  @Get('permissions')
  @UseGuards(PermissionGuard)
  @RequirePermission('roles.view')
  permissions() {
    return PERMISSIONS;
  }

  @Get('roles')
  @UseGuards(PermissionGuard)
  @RequirePermission('roles.view')
  async roles(@Req() req: AuthzRequest) {
    return this.inTenant(req, async (tx) => {
      // One query at a time: a transaction runs on a single connection.
      const modules = new Set(
        (await tx.tenantModule.findMany({ select: { moduleKey: true } })).map((m) => m.moduleKey),
      );
      const rows = await tx.role.findMany({
        select: {
          id: true,
          key: true,
          nameAr: true,
          nameEn: true,
          isSystem: true,
          permissions: { select: { permissionKey: true } },
          _count: { select: { members: true, invitations: true } },
        },
        // Presets are created in one transaction and share a timestamp; ids keep their order.
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      // A ready role for an app the company does not use stays out of the way, unless held.
      return rows.filter((r) => {
        const preset = PRESET_ROLES.find((p) => p.key === r.key);
        return (
          !preset ||
          preset.modules.some((m) => modules.has(m)) ||
          r._count.members + r._count.invitations > 0
        );
      });
    }).then((rows) =>
      rows.map((r) => ({
        id: r.id,
        key: r.key,
        nameAr: r.nameAr,
        nameEn: r.nameEn,
        isSystem: r.isSystem,
        permissions:
          r.key === OWNER_ROLE ? [...PERMISSION_KEYS] : r.permissions.map((p) => p.permissionKey),
        memberCount: r._count.members,
      })),
    );
  }

  @Post('roles')
  @HttpCode(201)
  @UseGuards(PermissionGuard)
  @RequirePermission('roles.manage')
  async createRole(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(RoleBody)) body: z.infer<typeof RoleBody>,
  ) {
    this.checkGrantable(req, body.permissions);
    const tenantId = req.auth!.tenantId!;
    try {
      return await this.inTenant(req, async (tx) => {
        const role = await tx.role.create({
          data: { tenantId, key: body.key, nameAr: body.nameAr, nameEn: body.nameEn },
          select: { id: true },
        });
        await tx.rolePermission.createMany({
          data: [...new Set(body.permissions)].map((permissionKey) => ({
            tenantId,
            roleId: role.id,
            permissionKey,
          })),
        });
        await this.audit(tx, req, 'role.create', 'role', role.id);
        return role;
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002')
        throw new ConflictException({ code: 'ROLE_KEY_TAKEN' });
      throw err;
    }
  }

  @Patch('roles/:id')
  @UseGuards(PermissionGuard)
  @RequirePermission('roles.manage')
  async updateRole(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(RolePatch)) body: z.infer<typeof RolePatch>,
  ) {
    if (body.permissions) this.checkGrantable(req, body.permissions);
    const tenantId = req.auth!.tenantId!;
    return this.inTenant(req, async (tx) => {
      const role = await tx.role.findUnique({
        where: { id },
        select: { key: true, isSystem: true },
      });
      if (!role) throw new NotFoundException({ code: 'ROLE_NOT_FOUND' });
      if (role.isSystem) throw new ForbiddenException({ code: 'SYSTEM_ROLE_LOCKED' });
      await tx.role.update({
        where: { id },
        data: { nameAr: body.nameAr, nameEn: body.nameEn },
        select: { id: true },
      });
      if (body.permissions) {
        await tx.rolePermission.deleteMany({ where: { roleId: id } });
        await tx.rolePermission.createMany({
          data: [...new Set(body.permissions)].map((permissionKey) => ({
            tenantId,
            roleId: id,
            permissionKey,
          })),
        });
      }
      await this.audit(tx, req, 'role.update', 'role', id);
      return { id };
    });
  }

  @Delete('roles/:id')
  @HttpCode(204)
  @UseGuards(PermissionGuard)
  @RequirePermission('roles.manage')
  async deleteRole(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.inTenant(req, async (tx) => {
      const role = await tx.role.findUnique({
        where: { id },
        select: { isSystem: true, _count: { select: { members: true, invitations: true } } },
      });
      if (!role) throw new NotFoundException({ code: 'ROLE_NOT_FOUND' });
      if (role.isSystem) throw new ForbiddenException({ code: 'SYSTEM_ROLE_LOCKED' });
      if (role._count.members > 0 || role._count.invitations > 0)
        throw new ConflictException({ code: 'ROLE_IN_USE' });
      await tx.role.delete({ where: { id }, select: { id: true } });
      await this.audit(tx, req, 'role.delete', 'role', id);
    });
  }

  // ---------- members ----------

  @Get('members')
  @UseGuards(PermissionGuard)
  @RequirePermission('members.view')
  async members(@Req() req: AuthzRequest): Promise<MemberView[]> {
    const rows = await this.inTenant(req, (tx) =>
      tx.membership.findMany({
        select: {
          id: true,
          status: true,
          joinedAt: true,
          expiresAt: true,
          user: { select: { id: true, email: true, managedByTenantId: true } },
          roles: {
            select: {
              roleId: true,
              scopeType: true,
              scopeId: true,
              role: { select: { key: true } },
            },
          },
        },
        orderBy: { createdAt: 'asc' },
      }),
    );
    return rows.map((m) => ({
      id: m.id,
      userId: m.user.id,
      email: loginName(m.user.email),
      staff: Boolean(m.user.managedByTenantId),
      status: m.status,
      joinedAt: m.joinedAt,
      support: Boolean(m.expiresAt),
      roles: m.roles.map((r) => ({
        roleId: r.roleId,
        roleKey: r.role.key,
        scopeType: r.scopeType,
        scopeId: r.scopeId,
      })),
    }));
  }

  @Put('members/:id/roles')
  @UseGuards(PermissionGuard)
  @RequirePermission('members.manage')
  async setRoles(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(AssignBody)) body: z.infer<typeof AssignBody>,
  ) {
    const tenantId = req.auth!.tenantId!;
    return this.inTenant(req, async (tx) => {
      const member = await tx.membership.findUnique({
        where: { id },
        select: {
          id: true,
          status: true,
          expiresAt: true,
          user: { select: { managedByTenantId: true } },
        },
      });
      if (!member) throw new NotFoundException({ code: 'MEMBER_NOT_FOUND' });
      // A support visit holds no roles; it is ended from the company settings.
      if (member.expiresAt) throw new ConflictException({ code: 'SUPPORT_MEMBERSHIP' });
      const roles = await tx.role.findMany({
        where: { id: { in: body.roles.map((r) => r.roleId) } },
        select: { id: true, key: true, permissions: { select: { permissionKey: true } } },
      });
      if (roles.length !== new Set(body.roles.map((r) => r.roleId)).size) {
        throw new BadRequestException({ code: 'ROLE_NOT_FOUND' });
      }
      for (const r of roles) {
        this.checkGrantable(
          req,
          r.key === OWNER_ROLE ? [...PERMISSION_KEYS] : r.permissions.map((p) => p.permissionKey),
          r.key,
        );
      }
      await this.checkBranches(tx, body.roles);
      for (const r of body.roles) {
        const key = roles.find((x) => x.id === r.roleId)!.key;
        this.checkOwnerScope(key, r);
        // An owner must be able to recover the account by email.
        if (key === OWNER_ROLE && member.user.managedByTenantId) {
          throw new BadRequestException({ code: 'OWNER_NEEDS_EMAIL' });
        }
      }

      const keepsOwner = body.roles.some(
        (r) => r.scopeType === 'tenant' && roles.find((x) => x.id === r.roleId)?.key === OWNER_ROLE,
      );
      await this.guardOwnerTarget(tx, req, id);
      if (!keepsOwner) await this.ensureAnotherOwner(tx, id);

      await tx.membershipRole.deleteMany({ where: { membershipId: id } });
      await tx.membershipRole.createMany({
        data: body.roles.map((r) => ({
          tenantId,
          membershipId: id,
          roleId: r.roleId,
          ...scopeOf(r),
        })),
        skipDuplicates: true,
      });
      await this.audit(tx, req, 'member.roles.set', 'membership', id);
      return { id };
    });
  }

  @Post('members/:id/disable')
  @HttpCode(200)
  @UseGuards(PermissionGuard)
  @RequirePermission('members.manage')
  async disable(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    let staffUserId: string | null = null;
    const result = await this.inTenant(req, async (tx) => {
      const member = await tx.membership.findUnique({
        where: { id },
        select: {
          id: true,
          expiresAt: true,
          user: { select: { id: true, managedByTenantId: true } },
        },
      });
      if (!member) throw new NotFoundException({ code: 'MEMBER_NOT_FOUND' });
      if (id === req.grants!.membershipId)
        throw new ForbiddenException({ code: 'CANNOT_DISABLE_SELF' });
      // Disabling a support visit also withdraws the permission, or staff could walk back in.
      if (member.expiresAt) {
        await tx.supportAccess.updateMany({ data: { expiresAt: new Date() } });
      }
      await this.guardOwnerTarget(tx, req, id);
      await this.ensureAnotherOwner(tx, id);
      await tx.membership.update({
        where: { id },
        data: { status: 'disabled' },
        select: { id: true },
      });
      await this.audit(tx, req, 'member.disable', 'membership', id);
      if (member.user.managedByTenantId) staffUserId = member.user.id;
      return { id, status: 'disabled' };
    });
    // Signs the employee out of every device at once.
    if (staffUserId) await this.auth.revokeAllSessions(staffUserId);
    return result;
  }

  // ---------- invitations ----------

  @Get('invitations')
  @UseGuards(PermissionGuard)
  @RequirePermission('members.view')
  async invitations(@Req() req: AuthzRequest): Promise<InvitationView[]> {
    return this.inTenant(req, (tx) =>
      tx.invitation.findMany({
        where: { acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
        select: {
          id: true,
          email: true,
          roleId: true,
          scopeType: true,
          scopeId: true,
          expiresAt: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
      }),
    );
  }

  @Post('invitations')
  @HttpCode(201)
  @UseGuards(PermissionGuard)
  @RequirePermission('members.invite')
  async invite(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(InviteBody)) body: z.infer<typeof InviteBody>,
  ) {
    const tenantId = req.auth!.tenantId!;
    this.limiter.hit(`invite:${tenantId}`, 50, 60 * 60 * 1000);
    const token = newToken();
    const { id, companyName } = await this.inTenant(req, async (tx) => {
      await requireOwnerMfa(tx, req);
      const role = await tx.role.findUnique({
        where: { id: body.roleId },
        select: { key: true, permissions: { select: { permissionKey: true } } },
      });
      if (!role) throw new BadRequestException({ code: 'ROLE_NOT_FOUND' });
      this.checkGrantable(
        req,
        role.key === OWNER_ROLE
          ? [...PERMISSION_KEYS]
          : role.permissions.map((p) => p.permissionKey),
        role.key,
      );
      await this.checkBranches(tx, [body]);
      this.checkOwnerScope(role.key, body);
      const sub = await tx.subscription.findUnique({
        where: { tenantId },
        select: { userLimit: true },
      });
      if (sub?.userLimit != null) {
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
      const tenant = await tx.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { legalName: true },
      });
      const inv = await tx.invitation.create({
        data: {
          tenantId,
          email: body.email,
          roleId: body.roleId,
          ...scopeOf(body),
          tokenHash: hashToken(token),
          invitedBy: req.auth!.userId,
          expiresAt: new Date(Date.now() + INVITE_TTL_MS),
        },
        select: { id: true },
      });
      await this.audit(tx, req, 'invitation.create', 'invitation', inv.id);
      return { id: inv.id, companyName: tenant.legalName };
    });
    const link = `${this.env.WEB_ORIGIN}/accept-invitation?token=${encodeURIComponent(token)}`;
    try {
      // The invited person's language if they have an account, else the inviter's.
      const locale =
        (await userLocale(this.prisma, body.email)) ??
        (await this.prisma.forUser(req.auth!.userId, async (tx) => {
          const me = await tx.user.findUnique({
            where: { id: req.auth!.userId },
            select: { locale: true },
          });
          return me?.locale as Locale | undefined;
        }));
      await this.mailer.send({
        to: body.email,
        ...invitationMail(locale, this.env.WEB_ORIGIN, companyName, link),
      });
    } catch (err) {
      this.log.error(`Invitation mail failed: ${(err as Error).message}`);
    }
    return { id };
  }

  @Delete('invitations/:id')
  @HttpCode(204)
  @UseGuards(PermissionGuard)
  @RequirePermission('members.invite')
  async revokeInvitation(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.inTenant(req, async (tx) => {
      const res = await tx.invitation.updateMany({
        where: { id, acceptedAt: null, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (res.count === 0) throw new NotFoundException({ code: 'INVITATION_NOT_FOUND' });
      await this.audit(tx, req, 'invitation.revoke', 'invitation', id);
    });
  }

  /** Accept an invitation sent to the signed-in user's own email. No company context needed. */
  @Post('invitations/accept')
  @HttpCode(200)
  async accept(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(AcceptBody)) body: z.infer<typeof AcceptBody>,
  ) {
    this.limiter.hit(`accept:${req.auth!.userId}`, 10, 15 * 60 * 1000);
    let rows: { tenant_id: string | null }[];
    try {
      rows = await this.prisma.client.$queryRaw<{ tenant_id: string | null }[]>`
      SELECT auth_accept_invitation(${hashToken(body.token)}, ${req.auth!.tokenHash}) AS tenant_id`;
    } catch (err) {
      if (String((err as Error).message).includes('USER_LIMIT_REACHED')) {
        throw new ConflictException({ code: 'USER_LIMIT_REACHED' });
      }
      throw err;
    }
    const tenantId = rows[0]?.tenant_id;
    if (!tenantId) throw new BadRequestException({ code: 'INVITATION_INVALID' });
    await this.auth.setActiveTenant(req.auth!.tokenHash, tenantId);
    const userId = req.auth!.userId;
    await this.prisma.forContext({ tenantId, userId }, async (tx) => {
      const me = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: { email: true },
      });
      const owners = (await this.notifier.owners(tx, tenantId)).filter((id) => id !== userId);
      await this.notifier.notify(tx, tenantId, owners, {
        kind: 'member.joined',
        titleAr: 'انضم مستخدم جديد',
        titleEn: 'A new user joined',
        bodyAr: `${loginName(me.email)} قبل الدعوة وانضم للشركة.`,
        bodyEn: `${me.email} accepted the invitation and joined.`,
        link: '/settings/members',
        email: true,
      });
    });
    return { companyId: tenantId };
  }

  // ---------- helpers ----------

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  /** Nobody can hand out a permission they do not hold, and only an owner can make an owner. */
  private checkGrantable(req: AuthzRequest, keys: string[], roleKey?: string): void {
    const g = req.grants!;
    if (roleKey === OWNER_ROLE && !g.isOwner)
      throw new ForbiddenException({ code: 'ONLY_OWNER_CAN_GRANT_OWNER' });
    for (const k of keys) {
      if (!PERMISSION_KEYS.has(k))
        throw new BadRequestException({ code: 'UNKNOWN_PERMISSION', permission: k });
      if (!AuthzService.allows(g, k))
        throw new ForbiddenException({ code: 'CANNOT_GRANT_PERMISSION', permission: k });
    }
  }

  /** The owner is owner of the whole company: a branch owner would skip the MFA requirement. */
  private checkOwnerScope(roleKey: string, scope: ScopeIn): void {
    if (roleKey === OWNER_ROLE && scope.scopeType === 'branch')
      throw new BadRequestException({ code: 'OWNER_ROLE_COMPANY_ONLY' });
  }

  private async checkBranches(tx: TenantTx, scopes: ScopeIn[]): Promise<void> {
    const ids = scopes.flatMap((s) => (s.scopeType === 'branch' ? [s.scopeId] : []));
    if (ids.length === 0) return;
    const found = await tx.branch.count({ where: { id: { in: ids } } });
    if (found !== new Set(ids).size) throw new BadRequestException({ code: 'BRANCH_NOT_FOUND' });
  }

  /** Only an owner may change or disable another owner. */
  private async guardOwnerTarget(
    tx: TenantTx,
    req: AuthzRequest,
    membershipId: string,
  ): Promise<void> {
    if (req.grants!.isOwner) return;
    const targetIsOwner = await tx.membershipRole.count({
      where: { membershipId, scopeType: 'tenant', role: { key: OWNER_ROLE } },
    });
    if (targetIsOwner > 0) throw new ForbiddenException({ code: 'ONLY_OWNER_CAN_CHANGE_OWNER' });
  }

  /** The company must keep at least one active owner. */
  private async ensureAnotherOwner(tx: TenantTx, membershipId: string): Promise<void> {
    // Two owners removing each other queue up here; the second then sees the first one's result.
    await tx.$executeRaw`
      SELECT 1 FROM memberships
       WHERE id IN (SELECT mr.membership_id FROM membership_roles mr
                      JOIN roles r ON r.id = mr.role_id
                     WHERE r.key = ${OWNER_ROLE} AND mr.scope_type = 'tenant')
       ORDER BY id FOR UPDATE`;
    const isOwner = await tx.membershipRole.count({
      where: { membershipId, scopeType: 'tenant', role: { key: OWNER_ROLE } },
    });
    if (isOwner === 0) return;
    const others = await tx.membershipRole.count({
      where: {
        scopeType: 'tenant',
        role: { key: OWNER_ROLE },
        membershipId: { not: membershipId },
        membership: { status: 'active', expiresAt: null },
      },
    });
    if (others === 0) throw new ConflictException({ code: 'LAST_OWNER' });
  }

  private async audit(
    tx: TenantTx,
    req: AuthzRequest,
    action: string,
    entity: string,
    entityId: string,
  ) {
    await tx.auditLog.create({
      data: {
        id: randomUUID(),
        tenantId: req.auth!.tenantId!,
        actorId: req.auth!.userId,
        actorType: 'user',
        action,
        entity,
        entityId,
      },
      select: { id: true },
    });
  }
}
