import { OWNER_ROLE } from '../authz/permissions.js';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { writeAudit } from '../common/audit.js';
import { NotifyService } from '../notifications/notify.service.js';
import { matches, type ApprovalFacts, type Condition } from './conditions.js';
import { DOC_TYPE_KEYS } from './doc-types.js';

export interface LevelSnapshot {
  level: number;
  approverType: 'role' | 'user';
  approverId: string;
  minApprovals: number;
}

export interface RequestRow {
  id: string;
  tenantId: string;
  docType: string;
  docId: string;
  levels: Prisma.JsonValue;
  facts: Prisma.JsonValue;
  status: string;
  currentLevel: number;
  requestedBy: string;
}

export type DecisionHook = (tx: TenantTx, request: RequestRow) => Promise<void>;

/** Who a user can act as right now: themselves, plus anyone who delegated to them. */
interface Actor {
  userId: string;
  principals: string[];
}

const REQUEST_SELECT = {
  id: true,
  tenantId: true,
  docType: true,
  docId: true,
  levels: true,
  facts: true,
  status: true,
  currentLevel: true,
  requestedBy: true,
} as const;

/**
 * The approval engine (docs/REQUIREMENTS.md FR-CORE-10). Everything runs inside the
 * caller's tenant transaction, so a document and its approval change together.
 */
/** The owner role means the whole company; a row on a branch counts for nothing. */
const OWNER_ON_COMPANY_ONLY = {
  NOT: { scopeType: 'branch' as const, role: { key: OWNER_ROLE } },
};

@Injectable()
export class ApprovalsService {
  private readonly hooks = new Map<string, DecisionHook>();

  constructor(private readonly notifier: NotifyService) {}

  /** A module registers what happens to its document once a request is approved or rejected. */
  onDecided(docType: string, hook: DecisionHook): void {
    this.hooks.set(docType, hook);
  }

  /**
   * Ask for approval. Returns approved with no request when no active policy matches,
   * so the caller can go ahead.
   */
  async submit(
    tx: TenantTx,
    input: {
      tenantId: string;
      docType: string;
      docId: string;
      facts: ApprovalFacts;
      requestedBy: string;
    },
  ): Promise<{ status: 'approved' | 'pending'; requestId: string | null }> {
    if (!DOC_TYPE_KEYS.has(input.docType))
      throw new BadRequestException({ code: 'UNKNOWN_DOC_TYPE' });
    const policies = await tx.approvalPolicy.findMany({
      where: { docType: input.docType, isActive: true },
      select: {
        id: true,
        conditions: true,
        levels: {
          select: { level: true, approverType: true, approverId: true, minApprovals: true },
          orderBy: { level: 'asc' },
        },
      },
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
    });
    const policy = policies.find(
      (p) => p.levels.length > 0 && matches(p.conditions as unknown as Condition[], input.facts),
    );
    if (!policy) return { status: 'approved', requestId: null };

    const levels: LevelSnapshot[] = policy.levels.map((l) => ({
      level: l.level,
      approverType: l.approverType as 'role' | 'user',
      approverId: l.approverId,
      minApprovals: l.minApprovals,
    }));
    let request: { id: string };
    try {
      request = await tx.approvalRequest.create({
        data: {
          tenantId: input.tenantId,
          docType: input.docType,
          docId: input.docId,
          policyId: policy.id,
          levels: levels as unknown as Prisma.InputJsonValue,
          facts: input.facts as Prisma.InputJsonValue,
          requestedBy: input.requestedBy,
        },
        select: { id: true },
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        throw new ConflictException({ code: 'APPROVAL_ALREADY_PENDING' });
      }
      throw err;
    }
    await this.notifyLevel(
      tx,
      input.tenantId,
      request.id,
      levels[0]!,
      input.facts,
      input.requestedBy,
    );
    return { status: 'pending', requestId: request.id };
  }

  async decide(
    tx: TenantTx,
    input: {
      tenantId: string;
      requestId: string;
      userId: string;
      decision: 'approve' | 'reject';
      comment?: string;
    },
  ): Promise<{ status: string; currentLevel: number }> {
    const req = await this.lockRequest(tx, input.requestId);
    if (req.status !== 'pending') throw new ConflictException({ code: 'REQUEST_CLOSED' });
    if (input.decision === 'reject' && !input.comment) {
      throw new BadRequestException({ code: 'REJECT_REASON_REQUIRED' });
    }
    const levels = req.levels as unknown as LevelSnapshot[];
    const level = levels.find((l) => l.level === req.currentLevel)!;
    const actor = await this.actor(tx, input.userId);
    const acted = await tx.approvalAction.findMany({
      where: { requestId: req.id },
      select: { actorId: true, onBehalfOf: true, decision: true, level: true },
    });
    const principal = await this.eligiblePrincipal(tx, req, level, actor, acted);
    if (!principal) throw new ForbiddenException({ code: 'NOT_AN_APPROVER' });

    await tx.approvalAction.create({
      data: {
        tenantId: input.tenantId,
        requestId: req.id,
        level: level.level,
        actorId: input.userId,
        onBehalfOf: principal === input.userId ? null : principal,
        decision: input.decision,
        comment: input.comment ?? null,
      },
      select: { id: true },
    });

    let status = 'pending';
    let currentLevel = req.currentLevel;
    if (input.decision === 'reject') {
      status = 'rejected';
    } else {
      const approvals =
        acted.filter((a) => a.level === level.level && a.decision === 'approve').length + 1;
      if (approvals >= level.minApprovals) {
        const next = levels.find((l) => l.level > level.level);
        if (next) currentLevel = next.level;
        else status = 'approved';
      }
    }
    await tx.approvalRequest.update({
      where: { id: req.id },
      data: {
        status: status as 'pending' | 'approved' | 'rejected',
        currentLevel,
        ...(status !== 'pending' ? { decidedAt: new Date() } : {}),
      },
      select: { id: true },
    });
    await writeAudit(tx, {
      tenantId: input.tenantId,
      actorId: input.userId,
      action: `approval.${input.decision}`,
      entity: req.docType,
      entityId: req.docId,
      after: { requestId: req.id, level: level.level, status, onBehalfOf: principal },
    });

    const facts = req.facts as ApprovalFacts;
    if (status === 'pending' && currentLevel !== req.currentLevel) {
      const next = levels.find((l) => l.level === currentLevel)!;
      await this.notifyLevel(tx, input.tenantId, req.id, next, facts, req.requestedBy);
    } else if (status !== 'pending') {
      await this.notifier.notify(tx, input.tenantId, [req.requestedBy], {
        kind: `approval.${status}`,
        titleAr: status === 'approved' ? 'تمت الموافقة على طلبك' : 'تم رفض طلبك',
        titleEn: status === 'approved' ? 'Your request was approved' : 'Your request was rejected',
        bodyAr: input.comment,
        bodyEn: input.comment,
        link: `/approvals/${req.id}`,
        email: true,
      });
      const hook = this.hooks.get(req.docType);
      if (hook) await hook(tx, { ...req, status, currentLevel });
    }
    return { status, currentLevel };
  }

  /** The person who asked can withdraw while it is still open. */
  async cancel(tx: TenantTx, tenantId: string, requestId: string, userId: string): Promise<void> {
    const req = await this.lockRequest(tx, requestId);
    if (req.requestedBy !== userId)
      throw new ForbiddenException({ code: 'ONLY_REQUESTER_CAN_CANCEL' });
    if (req.status !== 'pending') throw new ConflictException({ code: 'REQUEST_CLOSED' });
    await tx.approvalRequest.update({
      where: { id: requestId },
      data: { status: 'cancelled', decidedAt: new Date() },
      select: { id: true },
    });
    await writeAudit(tx, {
      tenantId,
      actorId: userId,
      action: 'approval.cancel',
      entity: req.docType,
      entityId: req.docId,
      after: { requestId },
    });
    // The document goes back to its owner (a stock adjustment returns to draft).
    const hook = this.hooks.get(req.docType);
    if (hook) await hook(tx, { ...req, status: 'cancelled' });
  }

  /** Pending requests the user can act on now, directly or for someone who delegated. */
  async inbox(tx: TenantTx, userId: string): Promise<RequestRow[]> {
    const actor = await this.actor(tx, userId);
    const pending = await tx.approvalRequest.findMany({
      where: { status: 'pending' },
      select: REQUEST_SELECT,
      orderBy: { createdAt: 'asc' },
      take: 500,
    });
    const out: RequestRow[] = [];
    for (const r of pending) {
      const level = (r.levels as unknown as LevelSnapshot[]).find(
        (l) => l.level === r.currentLevel,
      );
      if (!level) continue;
      const acted = await tx.approvalAction.findMany({
        where: { requestId: r.id },
        select: { actorId: true, onBehalfOf: true, decision: true, level: true },
      });
      if (await this.eligiblePrincipal(tx, r, level, actor, acted)) out.push(r);
    }
    return out;
  }

  /** May this user see the request: they asked, acted on it, or can act on it now. */
  async involved(tx: TenantTx, req: RequestRow, userId: string): Promise<boolean> {
    if (req.requestedBy === userId) return true;
    const acted = await tx.approvalAction.findMany({
      where: { requestId: req.id },
      select: { actorId: true, onBehalfOf: true, decision: true, level: true },
    });
    if (acted.some((a) => a.actorId === userId || a.onBehalfOf === userId)) return true;
    if (req.status !== 'pending') return false;
    const level = (req.levels as unknown as LevelSnapshot[]).find(
      (l) => l.level === req.currentLevel,
    );
    return Boolean(
      level && (await this.eligiblePrincipal(tx, req, level, await this.actor(tx, userId), acted)),
    );
  }

  // ---------- internals ----------

  private async lockRequest(tx: TenantTx, id: string): Promise<RequestRow> {
    // Row lock so two approvers deciding at once are applied one after the other.
    await tx.$executeRaw`SELECT 1 FROM approval_requests WHERE id = ${id}::uuid FOR UPDATE`;
    const req = await tx.approvalRequest.findUnique({ where: { id }, select: REQUEST_SELECT });
    if (!req) throw new NotFoundException({ code: 'REQUEST_NOT_FOUND' });
    return req;
  }

  private async actor(tx: TenantTx, userId: string): Promise<Actor> {
    const now = new Date();
    const delegations = await tx.approvalDelegation.findMany({
      where: { toUser: userId, revokedAt: null, startsAt: { lte: now }, endsAt: { gt: now } },
      select: { fromUser: true },
    });
    return { userId, principals: [userId, ...delegations.map((d) => d.fromUser)] };
  }

  /**
   * The person the actor can act as at this level, or null. Rules: the requester never
   * approves their own request (also not through a delegation), and nobody acts twice on
   * one request, in person or for someone else.
   */
  private async eligiblePrincipal(
    tx: TenantTx,
    req: RequestRow,
    level: LevelSnapshot,
    actor: Actor,
    acted: { actorId: string; onBehalfOf: string | null }[],
  ): Promise<string | null> {
    if (actor.userId === req.requestedBy) return null;
    const used = new Set(acted.flatMap((a) => [a.actorId, a.onBehalfOf ?? a.actorId]));
    if (used.has(actor.userId)) return null;
    const facts = req.facts as ApprovalFacts;
    for (const p of actor.principals) {
      if (p === req.requestedBy || used.has(p)) continue;
      if (await this.qualifies(tx, p, level, facts)) return p;
    }
    return null;
  }

  private async qualifies(
    tx: TenantTx,
    userId: string,
    level: LevelSnapshot,
    facts: ApprovalFacts,
  ): Promise<boolean> {
    const active = { userId, status: 'active' as const, expiresAt: null };
    if (level.approverType === 'user') {
      return level.approverId === userId && (await tx.membership.count({ where: active })) > 0;
    }
    const n = await tx.membershipRole.count({
      where: {
        roleId: level.approverId,
        membership: active,
        ...OWNER_ON_COMPANY_ONLY,
        OR: [
          { scopeType: 'tenant' },
          ...(facts.branchId ? [{ scopeType: 'branch' as const, scopeId: facts.branchId }] : []),
        ],
      },
    });
    return n > 0;
  }

  private async notifyLevel(
    tx: TenantTx,
    tenantId: string,
    requestId: string,
    level: LevelSnapshot,
    facts: ApprovalFacts,
    requestedBy: string,
  ): Promise<void> {
    let users: string[];
    if (level.approverType === 'user') {
      users = [level.approverId];
    } else {
      const rows = await tx.membershipRole.findMany({
        where: {
          roleId: level.approverId,
          membership: { status: 'active', expiresAt: null },
          ...OWNER_ON_COMPANY_ONLY,
          OR: [
            { scopeType: 'tenant' },
            ...(facts.branchId ? [{ scopeType: 'branch' as const, scopeId: facts.branchId }] : []),
          ],
        },
        select: { membership: { select: { userId: true } } },
      });
      users = rows.map((r) => r.membership.userId);
    }
    const now = new Date();
    const delegates = await tx.approvalDelegation.findMany({
      where: {
        fromUser: { in: users },
        revokedAt: null,
        startsAt: { lte: now },
        endsAt: { gt: now },
      },
      select: { toUser: true },
    });
    const all = [...users, ...delegates.map((d) => d.toUser)].filter((u) => u !== requestedBy);
    await this.notifier.notify(tx, tenantId, all, {
      kind: 'approval.requested',
      titleAr: 'طلب موافقة بانتظارك',
      titleEn: 'An approval is waiting for you',
      link: `/approvals/${requestId}`,
      email: true,
    });
  }
}
