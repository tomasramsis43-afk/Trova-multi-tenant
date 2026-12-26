import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { AuthedRequest } from '../auth/auth.types.js';
import { PrismaService } from '../database/prisma.service.js';

/**
 * Owner panel (docs/OWNER_PANEL.md). Only Trova staff listed in platform_admins, with
 * MFA on, pass. Everyone else gets 404 so the routes do not reveal themselves.
 * The database checks the same thing again in every RLS policy (is_platform_admin()).
 */
@Injectable()
export class PlatformGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const userId = req.auth?.userId;
    if (!userId || req.auth?.mfaPending) throw new NotFoundException();
    const rows = await this.prisma.forContext(
      { userId, platform: true },
      (tx) => tx.$queryRaw<{ ok: boolean }[]>`SELECT is_platform_admin() AS ok`,
    );
    if (!rows[0]?.ok) throw new NotFoundException();
    // Signed in without the code by choice: the panel still asks for it.
    if (req.auth!.mfaSkipped) throw new UnauthorizedException({ code: 'MFA_REQUIRED' });
    return true;
  }
}
