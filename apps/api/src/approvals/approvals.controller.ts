import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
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
import type { Prisma, TenantTx } from '@trova/db';
import { SessionGuard } from '../auth/session.guard.js';
import { AuthzService } from '../authz/authz.service.js';
import {
  PermissionGuard,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { writeAudit } from '../common/audit.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { ApprovalsService, type RequestRow } from './approvals.service.js';
import { Condition } from './conditions.js';
import { DOC_TYPES, DOC_TYPE_KEYS } from './doc-types.js';
import { loginName } from '../auth/staff.js';

const MAX_DELEGATION_DAYS = 90;

const LevelBody = z.strictObject({
  approverType: z.enum(['role', 'user']),
  approverId: z.string().uuid(),
  minApprovals: z.number().int().min(1).max(20).default(1),
});

const PolicyBody = z.strictObject({
  docType: z.string().refine((k) => DOC_TYPE_KEYS.has(k), 'Unknown document type'),
  name: z.string().trim().min(1).max(120),
  priority: z.number().int().min(0).max(10_000).default(100),
  conditions: z.array(Condition).max(20).default([]),
  levels: z.array(LevelBody).min(1).max(10),
  isActive: z.boolean().default(true),
});
const PolicyPatch = PolicyBody.omit({ docType: true })
  .partial()
  .extend({ version: z.number().int().min(1) });

const DecideBody = z.strictObject({ comment: z.string().trim().min(1).max(1000).optional() });
const RejectBody = z.strictObject({ comment: z.string().trim().min(1).max(1000) });

const RequestsQuery = z.strictObject({
  status: z.enum(['pending', 'approved', 'rejected', 'cancelled']).optional(),
  docType: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const DelegationBody = z
  .strictObject({
    toUserId: z.string().uuid(),
    startsAt: z.coerce.date(),
    endsAt: z.coerce.date(),
  })
  .refine((b) => b.endsAt > b.startsAt, 'endsAt must be after startsAt')
  .refine(
    (b) => b.endsAt.getTime() - b.startsAt.getTime() <= MAX_DELEGATION_DAYS * 86_400_000,
    `At most ${MAX_DELEGATION_DAYS} days`,
  );

export interface PolicyView {
  id: string;
  docType: string;
  name: string;
  priority: number;
  conditions: unknown;
  isActive: boolean;
  version: number;
  levels: { level: number; approverType: string; approverId: string; minApprovals: number }[];
}

export interface RequestView {
  id: string;
  docType: string;
  docId: string;
  status: string;
  currentLevel: number;
  levels: unknown;
  facts: unknown;
  requestedBy: string;
}

const POLICY_SELECT = {
  id: true,
  docType: true,
  name: true,
  priority: true,
  conditions: true,
  isActive: true,
  version: true,
  levels: {
    select: { level: true, approverType: true, approverId: true, minApprovals: true },
    orderBy: { level: 'asc' },
  },
} as const;

function view(r: RequestRow): RequestView {
  return {
    id: r.id,
    docType: r.docType,
    docId: r.docId,
    status: r.status,
    currentLevel: r.currentLevel,
    levels: r.levels,
    facts: r.facts,
    requestedBy: r.requestedBy,
  };
}

@Controller()
@UseGuards(SessionGuard, PermissionGuard)
export class ApprovalsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly approvals: ApprovalsService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  // ---------- policies ----------

  @Get('approval-doc-types')
  @RequirePermission('approvals.policies.view')
  docTypes() {
    return DOC_TYPES;
  }

  @Get('approval-policies')
  @RequirePermission('approvals.policies.view')
  async policies(@Req() req: AuthzRequest): Promise<PolicyView[]> {
    return this.inTenant(req, (tx) =>
      tx.approvalPolicy.findMany({
        select: POLICY_SELECT,
        orderBy: [{ docType: 'asc' }, { priority: 'asc' }],
      }),
    );
  }

  @Post('approval-policies')
  @HttpCode(201)
  @RequirePermission('approvals.policies.manage')
  async createPolicy(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(PolicyBody)) body: z.infer<typeof PolicyBody>,
  ): Promise<PolicyView> {
    const tenantId = req.auth!.tenantId!;
    return this.inTenant(req, async (tx) => {
      await this.checkApprovers(tx, body.levels);
      const p = await tx.approvalPolicy.create({
        data: {
          tenantId,
          docType: body.docType,
          name: body.name,
          priority: body.priority,
          conditions: body.conditions as Prisma.InputJsonValue,
          isActive: body.isActive,
        },
        select: { id: true },
      });
      await this.writeLevels(tx, tenantId, p.id, body.levels);
      await writeAudit(tx, {
        tenantId,
        actorId: req.auth!.userId,
        action: 'approval_policy.create',
        entity: 'approval_policy',
        entityId: p.id,
        after: body as unknown as Prisma.InputJsonValue,
      });
      return tx.approvalPolicy.findUniqueOrThrow({ where: { id: p.id }, select: POLICY_SELECT });
    });
  }

  /** Edits apply to new requests only; open requests keep the levels they started with. */
  @Patch('approval-policies/:id')
  @RequirePermission('approvals.policies.manage')
  async updatePolicy(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(PolicyPatch)) body: z.infer<typeof PolicyPatch>,
  ): Promise<PolicyView> {
    const tenantId = req.auth!.tenantId!;
    const { version, levels, conditions, ...rest } = body;
    return this.inTenant(req, async (tx) => {
      const current = await tx.approvalPolicy.findUnique({
        where: { id },
        select: { version: true },
      });
      if (!current) throw new NotFoundException({ code: 'POLICY_NOT_FOUND' });
      if (current.version !== version) {
        throw new ConflictException({ code: 'VERSION_CONFLICT', current: current.version });
      }
      if (levels) await this.checkApprovers(tx, levels);
      const res = await tx.approvalPolicy.updateMany({
        where: { id, version },
        data: {
          ...rest,
          ...(conditions ? { conditions: conditions as Prisma.InputJsonValue } : {}),
          version: { increment: 1 },
        },
      });
      if (res.count === 0) throw new ConflictException({ code: 'VERSION_CONFLICT' });
      if (levels) {
        await tx.approvalLevel.deleteMany({ where: { policyId: id } });
        await this.writeLevels(tx, tenantId, id, levels);
      }
      await writeAudit(tx, {
        tenantId,
        actorId: req.auth!.userId,
        action: 'approval_policy.update',
        entity: 'approval_policy',
        entityId: id,
        after: body as unknown as Prisma.InputJsonValue,
      });
      return tx.approvalPolicy.findUniqueOrThrow({ where: { id }, select: POLICY_SELECT });
    });
  }

  // ---------- requests ----------

  @Get('approvals/inbox')
  async inbox(@Req() req: AuthzRequest): Promise<RequestView[]> {
    return this.inTenant(req, async (tx) =>
      (await this.approvals.inbox(tx, req.auth!.userId)).map(view),
    );
  }

  @Get('approvals/requests')
  @RequirePermission('approvals.requests.view')
  async requests(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(RequestsQuery)) q: z.infer<typeof RequestsQuery>,
  ): Promise<RequestView[]> {
    return this.inTenant(req, async (tx) => {
      const rows = await tx.approvalRequest.findMany({
        where: {
          ...(q.status ? { status: q.status } : {}),
          ...(q.docType ? { docType: q.docType } : {}),
        },
        select: {
          id: true,
          tenantId: true,
          docType: true,
          docId: true,
          levels: true,
          facts: true,
          status: true,
          currentLevel: true,
          requestedBy: true,
        },
        orderBy: { createdAt: 'desc' },
        take: q.limit,
      });
      return rows.map(view);
    });
  }

  @Get('approvals/requests/:id')
  async request(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, async (tx) => {
      const r = await tx.approvalRequest.findUnique({
        where: { id },
        select: {
          id: true,
          tenantId: true,
          docType: true,
          docId: true,
          levels: true,
          facts: true,
          status: true,
          currentLevel: true,
          requestedBy: true,
          createdAt: true,
          decidedAt: true,
          actions: {
            select: {
              level: true,
              actorId: true,
              onBehalfOf: true,
              decision: true,
              comment: true,
              at: true,
            },
            orderBy: { at: 'asc' },
          },
        },
      });
      // Same answer for "not found" and "not yours to see".
      if (!r) throw new NotFoundException({ code: 'REQUEST_NOT_FOUND' });
      const canSeeAll = AuthzService.allows(req.grants!, 'approvals.requests.view');
      if (!canSeeAll && !(await this.approvals.involved(tx, r, req.auth!.userId))) {
        throw new NotFoundException({ code: 'REQUEST_NOT_FOUND' });
      }
      return {
        ...view(r),
        createdAt: r.createdAt,
        decidedAt: r.decidedAt,
        actions: r.actions,
      };
    });
  }

  @Post('approvals/requests/:id/approve')
  @HttpCode(200)
  async approve(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(DecideBody)) body: z.infer<typeof DecideBody>,
  ) {
    return this.inTenant(req, (tx) =>
      this.approvals.decide(tx, {
        tenantId: req.auth!.tenantId!,
        requestId: id,
        userId: req.auth!.userId,
        decision: 'approve',
        comment: body.comment,
      }),
    );
  }

  @Post('approvals/requests/:id/reject')
  @HttpCode(200)
  async reject(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(RejectBody)) body: z.infer<typeof RejectBody>,
  ) {
    return this.inTenant(req, (tx) =>
      this.approvals.decide(tx, {
        tenantId: req.auth!.tenantId!,
        requestId: id,
        userId: req.auth!.userId,
        decision: 'reject',
        comment: body.comment,
      }),
    );
  }

  @Post('approvals/requests/:id/cancel')
  @HttpCode(204)
  async cancel(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.inTenant(req, (tx) =>
      this.approvals.cancel(tx, req.auth!.tenantId!, id, req.auth!.userId),
    );
  }

  // ---------- delegations: hand my approvals to a colleague while I am away ----------

  @Get('approval-delegations')
  async delegations(@Req() req: AuthzRequest) {
    const userId = req.auth!.userId;
    return this.inTenant(req, (tx) =>
      tx.approvalDelegation.findMany({
        where: {
          OR: [{ fromUser: userId }, { toUser: userId }],
          revokedAt: null,
          endsAt: { gt: new Date() },
        },
        select: { id: true, fromUser: true, toUser: true, startsAt: true, endsAt: true },
        orderBy: { startsAt: 'asc' },
      }),
    );
  }

  /** Whom I may delegate to. Anyone may delegate, so this needs no members.view permission. */
  @Get('approval-delegations/candidates')
  async delegationCandidates(
    @Req() req: AuthzRequest,
  ): Promise<{ userId: string; email: string }[]> {
    const rows = await this.inTenant(req, (tx) =>
      tx.membership.findMany({
        where: { status: 'active', expiresAt: null, userId: { not: req.auth!.userId } },
        select: { user: { select: { id: true, email: true } } },
        orderBy: { user: { email: 'asc' } },
      }),
    );
    return rows.map((m) => ({ userId: m.user.id, email: loginName(m.user.email) }));
  }

  @Post('approval-delegations')
  @HttpCode(201)
  async delegate(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(DelegationBody)) body: z.infer<typeof DelegationBody>,
  ): Promise<{ id: string }> {
    const tenantId = req.auth!.tenantId!;
    const userId = req.auth!.userId;
    if (body.toUserId === userId)
      throw new BadRequestException({ code: 'CANNOT_DELEGATE_TO_SELF' });
    return this.inTenant(req, async (tx) => {
      const member = await tx.membership.count({
        where: { userId: body.toUserId, status: 'active', expiresAt: null },
      });
      if (member === 0) throw new BadRequestException({ code: 'NOT_A_MEMBER' });
      const d = await tx.approvalDelegation.create({
        data: {
          tenantId,
          fromUser: userId,
          toUser: body.toUserId,
          startsAt: body.startsAt,
          endsAt: body.endsAt,
        },
        select: { id: true },
      });
      await writeAudit(tx, {
        tenantId,
        actorId: userId,
        action: 'approval_delegation.create',
        entity: 'approval_delegation',
        entityId: d.id,
        after: {
          toUser: body.toUserId,
          startsAt: body.startsAt.toISOString(),
          endsAt: body.endsAt.toISOString(),
        },
      });
      return d;
    });
  }

  @Delete('approval-delegations/:id')
  @HttpCode(204)
  async revokeDelegation(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.inTenant(req, async (tx) => {
      const res = await tx.approvalDelegation.updateMany({
        where: { id, fromUser: req.auth!.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (res.count === 0) throw new NotFoundException({ code: 'DELEGATION_NOT_FOUND' });
    });
  }

  // ---------- helpers ----------

  private async checkApprovers(tx: TenantTx, levels: z.infer<typeof LevelBody>[]): Promise<void> {
    for (const l of levels) {
      const ok =
        l.approverType === 'role'
          ? (await tx.role.count({ where: { id: l.approverId } })) > 0
          : (await tx.membership.count({
              where: { userId: l.approverId, status: 'active', expiresAt: null },
            })) > 0;
      if (!ok)
        throw new BadRequestException({ code: 'APPROVER_NOT_FOUND', approverId: l.approverId });
      if (l.approverType === 'user' && l.minApprovals !== 1) {
        throw new BadRequestException({ code: 'USER_LEVEL_NEEDS_ONE_APPROVAL' });
      }
    }
  }

  private async writeLevels(
    tx: TenantTx,
    tenantId: string,
    policyId: string,
    levels: z.infer<typeof LevelBody>[],
  ): Promise<void> {
    await tx.approvalLevel.createMany({
      data: levels.map((l, i) => ({ tenantId, policyId, level: i + 1, ...l })),
    });
  }
}
