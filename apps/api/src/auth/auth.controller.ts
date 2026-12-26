import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Post,
  Put,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import type { CookieOptions, Response } from 'express';
import { z } from 'zod';
import { ENV, type Env } from '../config/env.js';
import { clientIp } from '../common/client-ip.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { newToken } from '../common/tokens.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { AuthService, EmailNotVerifiedError, InvalidCredentialsError } from './auth.service.js';
import { AllowMfaPending, AllowPasswordChange, SessionGuard } from './session.guard.js';
import { isReservedEmail, loginName, staffEmail } from './staff.js';
import { CSRF_COOKIE, SESSION_COOKIE, SESSION_TTL_MS, type AuthedRequest } from './auth.types.js';

const Email = z
  .string()
  .trim()
  .toLowerCase()
  .email()
  .max(254)
  .refine((e) => !isReservedEmail(e), 'Reserved address');
// docs/SECURITY.md: at least 10 characters, no composition rules.
const Password = z.string().min(10).max(200);

const RegisterBody = z.strictObject({
  email: Email,
  password: Password,
  phone: z
    .string()
    .trim()
    .regex(/^\+?[0-9]{8,15}$/)
    .optional(),
  locale: z.enum(['ar', 'en']).optional(),
});
const EmailBody = z.strictObject({ email: Email });
const TokenBody = z.strictObject({ token: z.string().min(20).max(200) });
const LoginPassword = z.string().min(1).max(200);
// An email, or an employee's company code and username.
const LoginBody = z.union([
  z.strictObject({ email: Email, password: LoginPassword }),
  z.strictObject({
    company: z.string().trim().toLowerCase().min(1).max(30),
    username: z.string().trim().toLowerCase().min(1).max(31),
    password: LoginPassword,
  }),
]);
const ResetBody = z.strictObject({ token: z.string().min(20).max(200), password: Password });

const LocaleBody = z.strictObject({ locale: z.enum(['ar', 'en']) });

const FIFTEEN_MIN = 15 * 60 * 1000;

@Controller()
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly limiter: RateLimiter,
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private ip(req: AuthedRequest): string {
    return clientIp(req, this.env.PROXY_SHARED_SECRET);
  }

  @Post('auth/register')
  @HttpCode(202)
  async register(
    @Req() req: AuthedRequest,
    @Body(new ZodPipe(RegisterBody)) body: z.infer<typeof RegisterBody>,
  ): Promise<{ status: 'check_email' }> {
    this.limiter.hit(`register:${this.ip(req)}`, 10, FIFTEEN_MIN);
    await this.auth.register(body);
    return { status: 'check_email' };
  }

  @Post('auth/resend-verification')
  @HttpCode(202)
  async resend(
    @Req() req: AuthedRequest,
    @Body(new ZodPipe(EmailBody)) body: z.infer<typeof EmailBody>,
  ): Promise<{ status: 'check_email' }> {
    this.limiter.hit(`resend:${this.ip(req)}`, 5, FIFTEEN_MIN);
    this.limiter.hit(`resend:${body.email}`, 3, FIFTEEN_MIN);
    await this.auth.resendVerification(body.email);
    return { status: 'check_email' };
  }

  @Post('auth/verify-email')
  @HttpCode(200)
  async verify(
    @Body(new ZodPipe(TokenBody)) body: z.infer<typeof TokenBody>,
  ): Promise<{ status: 'verified' }> {
    if (!(await this.auth.verifyEmail(body.token))) {
      throw new BadRequestException({ code: 'TOKEN_INVALID_OR_EXPIRED' });
    }
    return { status: 'verified' };
  }

  @Post('auth/login')
  @HttpCode(200)
  async login(
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) res: Response,
    @Body(new ZodPipe(LoginBody)) body: z.infer<typeof LoginBody>,
  ): Promise<{ status: 'signed_in' | 'mfa_required' }> {
    const email = 'email' in body ? body.email : staffEmail(body.company, body.username);
    const key = `login:${email}`;
    this.limiter.hit(key, 5, FIFTEEN_MIN);
    // Only failures count against the address: a whole office signs in from one.
    const ipKey = `login-ip:${this.ip(req)}`;
    this.limiter.check(ipKey, 30);
    try {
      const { token, mfaRequired } = await this.auth.login(
        email,
        body.password,
        req.header('user-agent'),
      );
      this.limiter.reset(key);
      res.cookie(SESSION_COOKIE, token, this.cookie(true));
      res.cookie(CSRF_COOKIE, newToken(), this.cookie(false));
      return { status: mfaRequired ? 'mfa_required' : 'signed_in' };
    } catch (err) {
      if (err instanceof InvalidCredentialsError) {
        this.limiter.hit(ipKey, 30, FIFTEEN_MIN);
        throw new UnauthorizedException({ code: 'INVALID_CREDENTIALS' });
      }
      if (err instanceof EmailNotVerifiedError)
        throw new ForbiddenException({ code: 'EMAIL_NOT_VERIFIED' });
      throw err;
    }
  }

  @Post('auth/forgot-password')
  @HttpCode(202)
  async forgot(
    @Req() req: AuthedRequest,
    @Body(new ZodPipe(EmailBody)) body: z.infer<typeof EmailBody>,
  ): Promise<{ status: 'check_email' }> {
    this.limiter.hit(`forgot:${this.ip(req)}`, 5, FIFTEEN_MIN);
    this.limiter.hit(`forgot:${body.email}`, 3, FIFTEEN_MIN);
    await this.auth.requestPasswordReset(body.email);
    return { status: 'check_email' };
  }

  @Post('auth/reset-password')
  @HttpCode(200)
  async reset(
    @Req() req: AuthedRequest,
    @Body(new ZodPipe(ResetBody)) body: z.infer<typeof ResetBody>,
  ): Promise<{ status: 'password_changed' }> {
    this.limiter.hit(`reset:${this.ip(req)}`, 10, FIFTEEN_MIN);
    if (!(await this.auth.resetPassword(body.token, body.password))) {
      throw new BadRequestException({ code: 'TOKEN_INVALID_OR_EXPIRED' });
    }
    return { status: 'password_changed' };
  }

  @Post('auth/logout')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  @AllowMfaPending()
  @AllowPasswordChange()
  async logout(
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.auth.logout(req.auth!.tokenHash);
    res.clearCookie(SESSION_COOKIE, this.cookie(true));
    res.clearCookie(CSRF_COOKIE, this.cookie(false));
  }

  /** The signed-in user, the companies they belong to, and the active one. */
  @Get('me')
  @UseGuards(SessionGuard)
  @AllowPasswordChange()
  async me(@Req() req: AuthedRequest) {
    const { userId, tenantId } = req.auth!;
    return this.prisma.forUser(userId, async (tx) => {
      const user = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: {
          id: true,
          email: true,
          phone: true,
          locale: true,
          emailVerifiedAt: true,
          mfaEnabledAt: true,
          mfaAtLogin: true,
          managedByTenantId: true,
        },
      });
      const memberships = await tx.membership.findMany({
        where: {
          userId,
          status: 'active',
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        },
        select: {
          tenant: { select: { id: true, legalName: true, tradeName: true, countryCode: true } },
        },
        orderBy: { createdAt: 'asc' },
      });
      const { mfaEnabledAt, managedByTenantId, email, ...rest } = user;
      return {
        user: {
          ...rest,
          email: loginName(email),
          mfaEnabled: Boolean(mfaEnabledAt),
          staff: Boolean(managedByTenantId),
          mustChangePassword: req.auth!.mustChangePassword,
        },
        companies: memberships.map((m) => m.tenant),
        activeCompanyId: tenantId,
      };
    });
  }

  @Put('me/locale')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async setLocale(
    @Req() req: AuthedRequest,
    @Body(new ZodPipe(LocaleBody)) body: z.infer<typeof LocaleBody>,
  ): Promise<void> {
    const { userId } = req.auth!;
    await this.prisma.forUser(userId, (tx) =>
      tx.user.update({
        where: { id: userId },
        data: { locale: body.locale },
        select: { id: true },
      }),
    );
  }

  private cookie(httpOnly: boolean): CookieOptions {
    return {
      httpOnly,
      secure: this.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: SESSION_TTL_MS,
    };
  }
}
