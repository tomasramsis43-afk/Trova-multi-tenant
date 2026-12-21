import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { safeEqual } from '../common/tokens.js';
import { AuthService } from './auth.service.js';
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE, type AuthedRequest } from './auth.types.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Requires a live session cookie, and a matching CSRF header on any write. */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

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
    req.auth = session;
    return true;
  }
}
