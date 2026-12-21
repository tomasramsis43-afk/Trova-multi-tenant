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
import { AuthzService, type Grants } from './authz.service.js';

const REQUIRED = 'trova:requiredPermission';

/** Company-wide permission the route needs. Use after SessionGuard. */
export const RequirePermission = (key: string) => SetMetadata(REQUIRED, key);

export type AuthzRequest = AuthedRequest & { grants?: Grants };

/**
 * Checks the permission on the server for every call (docs/AUTHORIZATION.md).
 * The company owner must have MFA on before using any guarded route (docs/SECURITY.md).
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
    private readonly authz: AuthzService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const key = this.reflector.get<string>(REQUIRED, context.getHandler());
    const req = context.switchToHttp().getRequest<AuthzRequest>();
    const auth = req.auth;
    if (!auth) throw new ForbiddenException({ code: 'NOT_SIGNED_IN' });
    if (!auth.tenantId) throw new ConflictException({ code: 'NO_ACTIVE_COMPANY' });
    const tenantId = auth.tenantId;

    const { grants, mfaOn } = await this.prisma.forContext(
      { tenantId, userId: auth.userId },
      async (tx) => ({
        grants: await this.authz.grants(tx, tenantId, auth.userId),
        mfaOn: Boolean(
          (await tx.user.findUnique({ where: { id: auth.userId }, select: { mfaEnabledAt: true } }))
            ?.mfaEnabledAt,
        ),
      }),
    );
    if (!grants) throw new ForbiddenException({ code: 'NOT_A_MEMBER' });
    if (grants.isOwner && !mfaOn) throw new ForbiddenException({ code: 'MFA_SETUP_REQUIRED' });
    if (key && !AuthzService.allows(grants, key)) {
      throw new ForbiddenException({ code: 'PERMISSION_DENIED', permission: key });
    }
    req.grants = grants;
    return true;
  }
}
