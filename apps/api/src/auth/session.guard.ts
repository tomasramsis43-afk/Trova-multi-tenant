import {
  SetMetadata,
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { safeEqual } from '../common/tokens.js';
import { AuthService } from './auth.service.js';
import {
  ALLOW_MFA_PENDING,
  ALLOW_PASSWORD_CHANGE,
  CSRF_COOKIE,
  CSRF_HEADER,
  SESSION_COOKIE,
  type AuthedRequest,
} from './auth.types.js';

/** Lets a half-signed-in session (password done, second factor not yet) reach a route. */
export const AllowMfaPending = () => SetMetadata(ALLOW_MFA_PENDING, true);

/** The few routes open while a temporary password is still in place. */
export const AllowPasswordChange = () => SetMetadata(ALLOW_PASSWORD_CHANGE, true);

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Requires a live session cookie, and a matching CSRF header on any write. */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly auth: AuthService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const token: unknown = req.cookies?.[SESSION_COOKIE];
    if (typeof token !== 'string' || token.length < 20) {
      throw new UnauthorizedException({ code: 'NOT_SIGNED_IN' });
    }
    if (!SAFE_METHODS.has(req.method)) {
      const cookie: unknown = req.cookies?.[CSRF_COOKIE];
      const header = req.header(CSRF_HEADER);
      if (typeof cookie !== 'string' || !header || !safeEqual(cookie, header)) {
        throw new ForbiddenException({ code: 'CSRF_CHECK_FAILED' });
      }
    }
    const session = await this.auth.resolveSession(token);
    if (!session) throw new UnauthorizedException({ code: 'SESSION_EXPIRED' });
    if (
      session.mfaPending &&
      !this.reflector.get<boolean>(ALLOW_MFA_PENDING, context.getHandler())
    ) {
      throw new UnauthorizedException({ code: 'MFA_REQUIRED' });
    }
    // The second factor comes first; after it, only the password change is open.
    if (
      session.mustChangePassword &&
      !session.mfaPending &&
      !this.reflector.get<boolean>(ALLOW_PASSWORD_CHANGE, context.getHandler())
    ) {
      throw new ForbiddenException({ code: 'PASSWORD_CHANGE_REQUIRED' });
    }
    req.auth = session;
    return true;
  }
}
