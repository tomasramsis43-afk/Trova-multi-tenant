import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { RateLimiter } from '../common/rate-limiter.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { AuthService } from './auth.service.js';
import type { AuthedRequest } from './auth.types.js';
import { MfaService, MfaStateError } from './mfa.service.js';
import { AllowMfaPending, AllowPasswordChange, SessionGuard } from './session.guard.js';

const CodeBody = z.strictObject({ code: z.string().trim().min(6).max(20) });
const DisableBody = z.strictObject({
  password: z.string().min(1).max(200),
  code: z.string().trim().min(6).max(20),
});

const AtLoginBody = DisableBody.extend({ ask: z.boolean() });

const PasswordChangeBody = z.strictObject({
  // Left out only by an account that has no password yet.
  currentPassword: z.string().min(1).max(200).optional(),
  newPassword: z.string().min(10).max(200),
});

const FIFTEEN_MIN = 15 * 60 * 1000;
// How fresh a sign-in must be to set the first password.
const RECENT_SIGN_IN = 15 * 60 * 1000;

@Controller()
@UseGuards(SessionGuard)
export class AccountController {
  constructor(
    private readonly auth: AuthService,
    private readonly mfa: MfaService,
    private readonly limiter: RateLimiter,
  ) {}

  /**
   * Second login step: a code from the authenticator app or a backup code. Also given later
   * by a session that signed in without it, before what still asks for it.
   */
  @Post('auth/mfa/verify')
  @HttpCode(200)
  @AllowMfaPending()
  @AllowPasswordChange()
  async verifyLogin(
    @Req() req: AuthedRequest,
    @Body(new ZodPipe(CodeBody)) body: z.infer<typeof CodeBody>,
  ): Promise<{ status: 'signed_in' }> {
    const { userId, tokenHash, mfaPending, mfaSkipped } = req.auth!;
    if (!mfaPending && !mfaSkipped) return { status: 'signed_in' };
    this.limiter.hit(`mfa:${userId}`, 5, FIFTEEN_MIN);
    if (!(await this.mfa.check(userId, body.code)) || !(await this.auth.completeMfa(tokenHash))) {
      throw new UnauthorizedException({ code: 'MFA_CODE_INVALID' });
    }
    this.limiter.reset(`mfa:${userId}`);
    return { status: 'signed_in' };
  }

  /** Change one's own password. Other devices are signed out. */
  @Post('me/password')
  @HttpCode(200)
  @AllowPasswordChange()
  async changePassword(
    @Req() req: AuthedRequest,
    @Body(new ZodPipe(PasswordChangeBody)) body: z.infer<typeof PasswordChangeBody>,
  ): Promise<{ status: 'password_changed' }> {
    const { userId, tokenHash } = req.auth!;
    this.limiter.hit(`password:${userId}`, 5, FIFTEEN_MIN);
    if (body.newPassword === body.currentPassword) {
      throw new BadRequestException({ code: 'PASSWORD_UNCHANGED' });
    }
    if (await this.auth.hasPassword(userId)) {
      if (
        !body.currentPassword ||
        !(await this.auth.changePassword(userId, body.currentPassword, body.newPassword))
      ) {
        throw new BadRequestException({ code: 'CURRENT_PASSWORD_WRONG' });
      }
    } else {
      // Nothing to check against, so the sign-in itself has to be fresh.
      const current = (await this.auth.listSessions(tokenHash)).find((s) => s.is_current);
      if (!current || Date.now() - current.created_at.getTime() > RECENT_SIGN_IN) {
        throw new ForbiddenException({ code: 'RECENT_SIGN_IN_REQUIRED' });
      }
      if (!(await this.auth.setFirstPassword(userId, body.newPassword))) {
        throw new BadRequestException({ code: 'CURRENT_PASSWORD_WRONG' });
      }
    }
    this.limiter.reset(`password:${userId}`);
    await this.auth.revokeOtherSessions(tokenHash);
    return { status: 'password_changed' };
  }

  @Post('me/mfa/setup')
  @HttpCode(200)
  async setup(@Req() req: AuthedRequest) {
    try {
      return await this.mfa.setup(req.auth!.userId);
    } catch (err) {
      if (err instanceof MfaStateError)
        throw new ConflictException({ code: 'MFA_ALREADY_ENABLED' });
      throw err;
    }
  }

  @Post('me/mfa/enable')
  @HttpCode(200)
  async enable(
    @Req() req: AuthedRequest,
    @Body(new ZodPipe(CodeBody)) body: z.infer<typeof CodeBody>,
  ) {
    try {
      const { backupCodes } = await this.mfa.enable(req.auth!.userId, body.code);
      if (backupCodes.length === 0) throw new BadRequestException({ code: 'MFA_CODE_INVALID' });
      return { status: 'enabled', backupCodes };
    } catch (err) {
      if (err instanceof MfaStateError)
        throw new ConflictException({ code: 'MFA_NO_PENDING_SETUP' });
      throw err;
    }
  }

  @Post('me/mfa/disable')
  @HttpCode(200)
  async disable(
    @Req() req: AuthedRequest,
    @Body(new ZodPipe(DisableBody)) body: z.infer<typeof DisableBody>,
  ) {
    const { userId } = req.auth!;
    this.limiter.hit(`mfa:${userId}`, 5, FIFTEEN_MIN);
    if (!(await this.mfa.disable(userId, body.password, body.code))) {
      throw new UnauthorizedException({ code: 'MFA_DISABLE_REFUSED' });
    }
    this.limiter.reset(`mfa:${userId}`);
    return { status: 'disabled' };
  }

  /** Whether the code is asked at every sign-in, or only for the owner panel. */
  @Post('me/mfa/at-login')
  @HttpCode(200)
  async atLogin(
    @Req() req: AuthedRequest,
    @Body(new ZodPipe(AtLoginBody)) body: z.infer<typeof AtLoginBody>,
  ): Promise<{ status: 'saved' }> {
    const { userId, tokenHash } = req.auth!;
    this.limiter.hit(`mfa:${userId}`, 5, FIFTEEN_MIN);
    if (!(await this.mfa.setAtLogin(userId, body.password, body.code, body.ask))) {
      throw new UnauthorizedException({ code: 'MFA_DISABLE_REFUSED' });
    }
    // Asking again is a tightening: devices that got in without the code go.
    if (body.ask) await this.auth.revokeOtherSessions(tokenHash);
    this.limiter.reset(`mfa:${userId}`);
    return { status: 'saved' };
  }

  /** "My devices": live sessions of the signed-in user. */
  @Get('me/sessions')
  async sessions(@Req() req: AuthedRequest) {
    const rows = await this.auth.listSessions(req.auth!.tokenHash);
    return rows.map((r) => ({
      id: r.id,
      userAgent: r.user_agent,
      createdAt: r.created_at,
      lastSeenAt: r.last_seen_at,
      current: r.is_current,
    }));
  }

  @Delete('me/sessions/:id')
  @HttpCode(204)
  async revoke(
    @Req() req: AuthedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    if (!(await this.auth.revokeOwnSession(req.auth!.tokenHash, id))) {
      throw new NotFoundException({ code: 'SESSION_NOT_FOUND' });
    }
  }

  @Post('me/sessions/revoke-others')
  @HttpCode(200)
  async revokeOthers(@Req() req: AuthedRequest): Promise<{ revoked: number }> {
    return { revoked: await this.auth.revokeOtherSessions(req.auth!.tokenHash) };
  }
}
