// Messages between the school and guardians, and the secret link to a guardian's own page.
import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { hashLink } from '../real-estate/portal.service.js';
import type { Ctx } from '../restaurant/common.js';
import { audit, findGroup } from './common.js';

export interface MessageInput {
  customerId?: string | null;
  groupId?: string | null;
  body: string;
}

const PAGE = 100;

@Injectable()
export class MessagesService {
  /**
   * The guardians a branch-bound member deals with: those with a place in their branches.
   * `null` is everyone.
   */
  private async familiesOf(tx: TenantTx, scope: BranchScope): Promise<Set<string> | null> {
    if (scope.kind === 'company') return null;
    const places = await tx.scEnrollment.findMany({
      where: { branchId: { in: [...scope.ids] } },
      select: { customerId: true },
      distinct: ['customerId'],
    });
    return new Set(places.map((p) => p.customerId));
  }

  /** A guardian is one who has a child here. */
  private async requireGuardian(tx: TenantTx, customerId: string) {
    const [student, place] = await Promise.all([
      tx.scStudent.findFirst({ where: { customerId }, select: { id: true } }),
      tx.scEnrollment.findFirst({ where: { customerId }, select: { id: true } }),
    ]);
    if (!student && !place) throw new NotFoundException({ code: 'GUARDIAN_NOT_FOUND' });
  }

  /**
   * The link shows all of a family's children, so a branch-bound member makes it only for a family
   * that is wholly in their branches.
   */
  private async requireWholeFamily(tx: TenantTx, scope: BranchScope, customerId: string) {
    await this.requireGuardian(tx, customerId);
    if (scope.kind === 'company') return;
    const students = await tx.scStudent.findMany({
      where: { customerId },
      select: { id: true },
    });
    const places = await tx.scEnrollment.findMany({
      where: { OR: [{ customerId }, { studentId: { in: students.map((s) => s.id) } }] },
      select: { branchId: true },
    });
    if (!places.length || places.some((p) => !inBranchScope(scope, p.branchId))) {
      throw new ForbiddenException({ code: 'GUARDIAN_OTHER_BRANCH' });
    }
  }

  async linkStatus(tx: TenantTx, scope: BranchScope, customerId: string) {
    await this.requireWholeFamily(tx, scope, customerId);
    const link = await tx.scGuardianLink.findFirst({
      where: { customerId, revokedAt: null },
      select: { createdAt: true },
    });
    return { since: link ? link.createdAt.toISOString().slice(0, 10) : null };
  }

  private revokeAll(tx: TenantTx, customerId: string) {
    return tx.scGuardianLink.updateMany({
      where: { customerId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /** A new link; the one before stops working. Shown this once. */
  async createLink(tx: TenantTx, ctx: Ctx, scope: BranchScope, customerId: string) {
    await tx.$executeRaw`SELECT 1 FROM customers WHERE id = ${customerId}::uuid FOR UPDATE`;
    await this.requireWholeFamily(tx, scope, customerId);
    await this.revokeAll(tx, customerId);
    const token = randomBytes(32).toString('base64url');
    await tx.scGuardianLink.create({
      data: {
        tenantId: ctx.tenantId,
        customerId,
        tokenHash: hashLink(token),
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'portal.create', 'customer', customerId, {});
    return { token };
  }

  async revokeLink(tx: TenantTx, ctx: Ctx, scope: BranchScope, customerId: string) {
    await this.requireWholeFamily(tx, scope, customerId);
    if (!(await this.revokeAll(tx, customerId)).count) {
      throw new NotFoundException({ code: 'PORTAL_LINK_NOT_FOUND' });
    }
    await audit(tx, ctx, 'portal.revoke', 'customer', customerId, {});
  }

  /** The latest messages a member may see, newest first; `customerId` narrows to one family. */
  async list(tx: TenantTx, scope: BranchScope, customerId?: string) {
    const families = await this.familiesOf(tx, scope);
    const groups = new Map(
      (await tx.scGroup.findMany({ select: { id: true, name: true, branchId: true } }))
        .filter((g) => inBranchScope(scope, g.branchId))
        .map((g) => [g.id, g.name]),
    );
    if (customerId && families && !families.has(customerId)) {
      throw new NotFoundException({ code: 'GUARDIAN_NOT_FOUND' });
    }
    const where = customerId
      ? { customerId }
      : families
        ? {
            OR: [
              { customerId: { in: [...families] } },
              { groupId: { in: [...groups.keys()] } },
              { direction: 'out', customerId: null, groupId: null },
            ],
          }
        : {};
    // What waits for an answer is listed first, however much was sent after it.
    const waiting = await tx.scMessage.findMany({
      where: { AND: [where, { direction: 'in', readAt: null }] },
      orderBy: { createdAt: 'desc' },
      take: PAGE,
    });
    const latest = await tx.scMessage.findMany({
      where: { AND: [where, { id: { notIn: waiting.map((m) => m.id) } }] },
      orderBy: { createdAt: 'desc' },
      take: PAGE - waiting.length,
    });
    const rows = [...waiting, ...latest];
    const names = new Map(
      (
        await tx.customer.findMany({
          where: { id: { in: rows.flatMap((r) => (r.customerId ? [r.customerId] : [])) } },
          select: { id: true, nameAr: true },
        })
      ).map((c) => [c.id, c.nameAr]),
    );
    const unread = await tx.scMessage.count({
      where: {
        direction: 'in',
        readAt: null,
        ...(customerId ? { customerId } : families ? { customerId: { in: [...families] } } : {}),
      },
    });
    return {
      unread,
      messages: rows.map((r) => ({
        id: r.id,
        direction: r.direction,
        customerId: r.customerId,
        guardian: r.customerId ? (names.get(r.customerId) ?? '') : null,
        group: r.groupId ? (groups.get(r.groupId) ?? '') : null,
        body: r.body,
        at: r.createdAt.toISOString(),
        read: !!r.readAt,
      })),
    };
  }

  async send(tx: TenantTx, ctx: Ctx, scope: BranchScope, input: MessageInput) {
    const { customerId = null, groupId = null } = input;
    if (customerId && groupId) throw new BadRequestException({ code: 'MESSAGE_TARGET_INVALID' });
    if (groupId) {
      await findGroup(tx, scope, groupId);
    } else if (customerId) {
      await this.requireGuardian(tx, customerId);
      const families = await this.familiesOf(tx, scope);
      if (families && !families.has(customerId)) {
        throw new NotFoundException({ code: 'GUARDIAN_NOT_FOUND' });
      }
    } else if (scope.kind !== 'company') {
      // To every family of the company is not a branch's to send.
      throw new ForbiddenException({ code: 'MESSAGE_ALL_COMPANY_ONLY' });
    }
    const message = await tx.scMessage.create({
      data: {
        tenantId: ctx.tenantId,
        direction: 'out',
        customerId,
        groupId,
        body: input.body,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'message.send', 'sc_message', message.id, {});
    return message;
  }

  async markRead(tx: TenantTx, scope: BranchScope, id: string) {
    const families = await this.familiesOf(tx, scope);
    const row = await tx.scMessage.findUnique({
      where: { id },
      select: { direction: true, customerId: true, readAt: true },
    });
    if (row?.direction !== 'in' || (families && !families.has(row.customerId!))) {
      throw new NotFoundException({ code: 'MESSAGE_NOT_FOUND' });
    }
    if (!row.readAt) {
      await tx.scMessage.update({
        where: { id },
        data: { readAt: new Date() },
        select: { id: true },
      });
    }
  }
}
