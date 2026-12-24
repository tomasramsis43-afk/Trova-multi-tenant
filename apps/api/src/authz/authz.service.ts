import { Injectable } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { OWNER_ROLE, PERMISSION_KEYS } from './permissions.js';

export interface Grants {
  membershipId: string;
  isOwner: boolean;
  support?: boolean;
  /** Permissions that apply to the whole company. */
  tenantWide: Set<string>;
  /** Permissions limited to given branches: key -> branch ids. */
  byBranch: Map<string, Set<string>>;
}

@Injectable()
export class AuthzService {
  /** The caller's active membership and what it may do, read inside the tenant transaction. */
  async grants(tx: TenantTx, tenantId: string, userId: string): Promise<Grants | null> {
    const membership = await tx.membership.findFirst({
      where: { tenantId, userId, status: 'active' },
      select: {
        id: true,
        expiresAt: true,
        roles: {
          select: {
            scopeType: true,
            scopeId: true,
            role: { select: { key: true, permissions: { select: { permissionKey: true } } } },
          },
        },
      },
    });
    if (!membership) return null;
    // A support visit: everything that only reads, whatever roles it was given, until it ends.
    if (membership.expiresAt) {
      // Checked on every request: the permission still stands, and the visitor is still staff
      // with a second factor.
      const now = new Date();
      const allowed = await tx.supportAccess.findUnique({ where: { tenantId } });
      const staff = await tx.$queryRaw<{ ok: boolean }[]>`
        SELECT is_support_staff(${userId}::uuid) AS ok`;
      if (membership.expiresAt <= now || !allowed || allowed.expiresAt <= now || !staff[0]?.ok) {
        return null;
      }
      return {
        membershipId: membership.id,
        isOwner: false,
        support: true,
        // Not what each person earns, as for the auditor role.
        tenantWide: new Set(
          [...PERMISSION_KEYS].filter((k) => /\.view(_all)?$/.test(k) && k !== 'payroll.runs.view'),
        ),
        byBranch: new Map<string, Set<string>>(),
      };
    }

    const tenantWide = new Set<string>();
    const byBranch = new Map<string, Set<string>>();
    let isOwner = false;
    for (const mr of membership.roles) {
      // The owner role means the whole company; on a branch it grants nothing.
      if (mr.role.key === OWNER_ROLE && mr.scopeType !== 'tenant') continue;
      const keys =
        mr.role.key === OWNER_ROLE
          ? [...PERMISSION_KEYS]
          : mr.role.permissions.map((p) => p.permissionKey);
      if (mr.role.key === OWNER_ROLE) isOwner = true;
      for (const k of keys) {
        if (!PERMISSION_KEYS.has(k)) continue;
        if (mr.scopeType === 'tenant') tenantWide.add(k);
        else if (mr.scopeId) {
          const set = byBranch.get(k) ?? new Set<string>();
          set.add(mr.scopeId);
          byBranch.set(k, set);
        }
      }
    }
    return { membershipId: membership.id, isOwner, tenantWide, byBranch };
  }

  static allows(g: Grants, key: string, branchId?: string): boolean {
    if (g.tenantWide.has(key)) return true;
    return branchId !== undefined && Boolean(g.byBranch.get(key)?.has(branchId));
  }
}
