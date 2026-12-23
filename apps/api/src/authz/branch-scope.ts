import { SetMetadata } from '@nestjs/common';
import type { Grants } from './authz.service.js';

// Branch-scoped roles (FR-CORE-07, docs/AUTHORIZATION.md section 7). Closed by default: a
// permission held only for a branch opens nothing unless the route opts in below.

export const BRANCH_ROUTE = 'trova:branchRoute';
export type BranchRoute = 'scoped' | 'shared';

/** The handler filters by `branchScope(req)`, so a branch holder of its permission may call it. */
export const BranchScoped = (): MethodDecorator => SetMetadata(BRANCH_ROUTE, 'scoped');

/** GET only: reference data with no branch, open to a branch holder of the permission. */
export const BranchShared = (): MethodDecorator => SetMetadata(BRANCH_ROUTE, 'shared');

export type BranchScope = { kind: 'company' } | { kind: 'branches'; ids: ReadonlySet<string> };

export const COMPANY_SCOPE: BranchScope = { kind: 'company' };

/** What this request may touch. Only the guard sets it, and only on `BranchScoped` routes. */
export function branchScope(req: { branchScope?: BranchScope }): BranchScope {
  if (!req.branchScope) throw new Error('Route is not marked @BranchScoped()');
  return req.branchScope;
}

/** A `where` fragment. Spread it last, so that no other filter replaces `branchId`. */
export function branchWhere(s: BranchScope): { branchId?: { in: string[] } } {
  return s.kind === 'company' ? {} : { branchId: { in: [...s.ids] } };
}

export function inBranchScope(s: BranchScope, branchId: string): boolean {
  return s.kind === 'company' || s.ids.has(branchId);
}

/** For a route that also reads something guarded by a second permission. Nowhere: an empty set. */
export function scopeFor(grants: Grants, key: string): BranchScope {
  if (grants.tenantWide.has(key)) return COMPANY_SCOPE;
  return { kind: 'branches', ids: grants.byBranch.get(key) ?? new Set() };
}
