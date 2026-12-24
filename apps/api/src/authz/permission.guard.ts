import {
  type CanActivate,
  ConflictException,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthedRequest } from '../auth/auth.types.js';
import { PrismaService } from '../database/prisma.service.js';
import {
  effectiveStatus,
  isWritable,
  type EffectiveStatus,
} from '../billing/subscription-status.js';
import { AuthzService, type Grants } from './authz.service.js';
import { ownerMfaDueAt } from './owner-mfa.js';
import { BRANCH_ROUTE, COMPANY_SCOPE, type BranchRoute, type BranchScope } from './branch-scope.js';

const REQUIRED = 'trova:requiredPermission';
const REQUIRED_ANY = 'trova:requiredAnyPermission';
const MODULE = 'trova:requiredModule';
const ALLOW_INACTIVE = 'trova:allowWhenInactive';

/**
 * The permission the route needs. It must be held company-wide, unless the route opts in to
 * branch holders (branch-scope.ts). Use after SessionGuard.
 */
export const RequirePermission = (key: string) => SetMetadata(REQUIRED, key);

/** Like `RequirePermission`, for a route that several roles share: any one of these is enough. */
export const RequireAnyPermission = (...keys: [string, ...string[]]) =>
  SetMetadata(REQUIRED_ANY, keys);

/** The route belongs to a module the company must have switched on. */
export const RequireModule = (key: string) => SetMetadata(MODULE, key);

/**
 * A write that stays allowed when the subscription is not active, such as managing
 * or paying for the subscription itself (docs/SUBSCRIPTIONS.md section 3).
 */
export const AllowWhenInactive = () => SetMetadata(ALLOW_INACTIVE, true);

export interface CompanyAccess {
  status: EffectiveStatus;
  writable: boolean;
  modules: Set<string>;
}

export type AuthzRequest = AuthedRequest & {
  grants?: Grants;
  access?: CompanyAccess;
  branchScope?: BranchScope;
};

const READ_METHODS = new Set(['GET', 'HEAD']);

/**
 * Checks the permission on the server for every call (docs/AUTHORIZATION.md).
 * The company owner must have MFA on to use any guarded route, after a short grace (owner-mfa.ts).
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
    private readonly authz: AuthzService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const one = this.reflector.get<string | undefined>(REQUIRED, context.getHandler());
    const keys = one
      ? [one]
      : (this.reflector.get<string[] | undefined>(REQUIRED_ANY, context.getHandler()) ?? []);
    const req = context.switchToHttp().getRequest<AuthzRequest>();
    const auth = req.auth;
    if (!auth) throw new ForbiddenException({ code: 'NOT_SIGNED_IN' });
    if (!auth.tenantId) throw new ConflictException({ code: 'NO_ACTIVE_COMPANY' });
    const tenantId = auth.tenantId;

    const { grants, mfaRequired, sub, modules } = await this.prisma.forContext(
      { tenantId, userId: auth.userId },
      async (tx) => {
        const grants = await this.authz.grants(tx, tenantId, auth.userId);
        const mfaOn = Boolean(
          (await tx.user.findUnique({ where: { id: auth.userId }, select: { mfaEnabledAt: true } }))
            ?.mfaEnabledAt,
        );
        return {
          grants,
          // Only an owner without MFA costs the extra look.
          mfaRequired:
            Boolean(grants?.isOwner) &&
            !mfaOn &&
            (await ownerMfaDueAt(tx, tenantId, auth.userId)) === null,
          sub: await tx.subscription.findUnique({
            where: { tenantId },
            select: {
              status: true,
              trialEndsAt: true,
              currentPeriodEnd: true,
              suspendedAt: true,
              cancelledAt: true,
            },
          }),
          modules: await tx.tenantModule.findMany({ select: { moduleKey: true } }),
        };
      },
    );
    if (!grants) throw new ForbiddenException({ code: 'NOT_A_MEMBER' });
    if (mfaRequired) throw new ForbiddenException({ code: 'MFA_SETUP_REQUIRED' });
    if (grants.support && !READ_METHODS.has(req.method)) {
      throw new ForbiddenException({ code: 'SUPPORT_READ_ONLY' });
    }

    // A company with no subscription row is treated as suspended: fail closed.
    const status = sub ? effectiveStatus(sub) : 'suspended';
    const access: CompanyAccess = {
      status,
      writable: isWritable(status),
      modules: new Set(modules.map((m) => m.moduleKey)),
    };
    const handler = context.getHandler();
    if (
      !access.writable &&
      !READ_METHODS.has(req.method) &&
      !this.reflector.get<boolean>(ALLOW_INACTIVE, handler)
    ) {
      throw new ForbiddenException({ code: 'SUBSCRIPTION_INACTIVE', status });
    }
    const moduleKey = this.reflector.getAllAndOverride<string | undefined>(MODULE, [
      handler,
      context.getClass(),
    ]);
    if (moduleKey && !access.modules.has(moduleKey)) {
      throw new ForbiddenException({ code: 'MODULE_DISABLED', module: moduleKey });
    }
    req.access = access;
    // Read from the handler only: a whole controller can never opt in by accident.
    const branchRoute = this.reflector.get<BranchRoute | undefined>(BRANCH_ROUTE, handler);
    if (branchRoute && !keys.length) throw new Error('A branch route needs @RequirePermission()');
    if (branchRoute === 'shared' && !READ_METHODS.has(req.method)) {
      throw new Error('@BranchShared() is for GET routes only');
    }
    let scope = COMPANY_SCOPE;
    if (keys.length && !keys.some((k) => AuthzService.allows(grants, k))) {
      const ids = new Set(
        branchRoute ? keys.flatMap((k) => [...(grants.byBranch.get(k) ?? [])]) : [],
      );
      if (!ids.size) {
        throw new ForbiddenException({ code: 'PERMISSION_DENIED', permission: keys[0] });
      }
      scope = { kind: 'branches', ids };
    }
    if (branchRoute === 'scoped') req.branchScope = scope;
    req.grants = grants;
    return true;
  }
}
