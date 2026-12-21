import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { Mailer } from '../mail/mailer.js';
import { hashToken, newToken } from '../common/tokens.js';
import { PasswordService } from './password.service.js';
import {
  EMAIL_TOKEN_TTL_MS,
  SESSION_IDLE,
  SESSION_TTL_MS,
  type AuthContext,
} from './auth.types.js';

export class InvalidCredentialsError extends Error {}
export class EmailNotVerifiedError extends Error {}

@Injectable()
export class AuthService {
  private readonly log = new Logger('AuthService');

  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly mailer: Mailer,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /**
   * Creates the account and mails a verification link. The answer is the same
   * whether or not the email was already registered, so it reveals nothing.
   */
  async register(input: {
    email: string;
    password: string;
    phone?: string | undefined;
  }): Promise<void> {
    const passwordHash = await this.passwords.hash(input.password);
    const token = newToken();
    const created = await this.prisma.client.$queryRaw<{ ok: boolean }[]>`
      SELECT auth_register_user(${randomUUID()}::uuid, ${input.email}, ${passwordHash}, ${input.phone ?? null},
        ${randomUUID()}::uuid, ${hashToken(token)}, ${new Date(Date.now() + EMAIL_TOKEN_TTL_MS)}::timestamptz) AS ok`;
    if (created[0]?.ok) await this.sendVerification(input.email, token);
  }

  /** Sends a fresh link if the account exists and is still unverified. Same answer either way. */
  async resendVerification(email: string): Promise<void> {
    const token = newToken();
    const issued = await this.prisma.client.$queryRaw<{ ok: boolean }[]>`
      SELECT auth_issue_email_token(${email}, ${randomUUID()}::uuid, ${hashToken(token)},
        ${new Date(Date.now() + EMAIL_TOKEN_TTL_MS)}::timestamptz) AS ok`;
    if (issued[0]?.ok) await this.sendVerification(email, token);
  }

  async verifyEmail(token: string): Promise<boolean> {
    const rows = await this.prisma.client.$queryRaw<{ user_id: string | null }[]>`
      SELECT auth_verify_email(${hashToken(token)}) AS user_id`;
    return Boolean(rows[0]?.user_id);
  }

  async login(
    email: string,
    password: string,
    userAgent: string | undefined,
  ): Promise<{ token: string }> {
    const rows = await this.prisma.client.$queryRaw<
      { user_id: string; password_hash: string; active: boolean; email_verified: boolean }[]
    >`SELECT * FROM auth_login_lookup(${email})`;
    const user = rows[0];
    const ok = user
      ? await this.passwords.verify(user.password_hash, password)
      : await this.passwords.verifyAgainstDummy(password);
    if (!user || !ok || !user.active) throw new InvalidCredentialsError();
    if (!user.email_verified) throw new EmailNotVerifiedError();

    const token = newToken();
    await this.prisma.client.$executeRaw`
      SELECT auth_create_session(${randomUUID()}::uuid, ${user.user_id}::uuid, ${hashToken(token)},
        ${new Date(Date.now() + SESSION_TTL_MS)}::timestamptz, ${userAgent ?? null})`;
    return { token };
  }

  async resolveSession(token: string): Promise<AuthContext | null> {
    const tokenHash = hashToken(token);
    const rows = await this.prisma.client.$queryRaw<
      { session_id: string; user_id: string; tenant_id: string | null }[]
    >`SELECT * FROM auth_resolve_session(${tokenHash}, ${SESSION_IDLE}::interval)`;
    const row = rows[0];
    return row
      ? { sessionId: row.session_id, userId: row.user_id, tenantId: row.tenant_id, tokenHash }
      : null;
  }

  async logout(tokenHash: string): Promise<void> {
    await this.prisma.client.$executeRaw`SELECT auth_revoke_session(${tokenHash})`;
  }

  async setActiveTenant(tokenHash: string, tenantId: string): Promise<boolean> {
    const rows = await this.prisma.client.$queryRaw<{ ok: boolean }[]>`
      SELECT auth_set_session_tenant(${tokenHash}, ${tenantId}::uuid) AS ok`;
    return Boolean(rows[0]?.ok);
  }

  private async sendVerification(email: string, token: string): Promise<void> {
    const link = `${this.env.WEB_ORIGIN}/verify-email?token=${encodeURIComponent(token)}`;
    try {
      await this.mailer.send({
        to: email,
        subject: 'تأكيد بريدك في Trova',
        text: `مرحبًا،\n\nلتأكيد بريدك في Trova افتح الرابط ده خلال 24 ساعة:\n${link}\n\nلو ما سجلتش في Trova، تجاهل الرسالة دي.`,
      });
    } catch (err) {
      // The account exists; the user can ask for a new link. Never log the token.
      this.log.error(`Verification mail failed: ${(err as Error).message}`);
    }
  }
}
