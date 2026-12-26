import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { Mailer } from '../mail/mailer.js';
import { resetMail, userLocale, verificationMail, type Locale } from '../mail/texts.js';
import { hashToken, newToken } from '../common/tokens.js';
import { PasswordService } from './password.service.js';
import {
  EMAIL_TOKEN_TTL_MS,
  RESET_TOKEN_TTL_MS,
  SESSION_IDLE,
  SESSION_TTL_MS,
  type AuthContext,
} from './auth.types.js';

export interface SessionRow {
  id: string;
  user_agent: string | null;
  created_at: Date;
  last_seen_at: Date;
  is_current: boolean;
}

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
    locale?: Locale | undefined;
  }): Promise<void> {
    const passwordHash = await this.passwords.hash(input.password);
    const token = newToken();
    const id = randomUUID();
    const created = await this.prisma.client.$queryRaw<{ ok: boolean }[]>`
      SELECT auth_register_user(${id}::uuid, ${input.email}, ${passwordHash}, ${input.phone ?? null},
        ${randomUUID()}::uuid, ${hashToken(token)}, ${new Date(Date.now() + EMAIL_TOKEN_TTL_MS)}::timestamptz) AS ok`;
    if (!created[0]?.ok) return;
    // The language the person signed up in is the account's until they change it.
    const { locale } = input;
    if (locale) {
      await this.prisma.forUser(id, (tx) =>
        tx.user.updateMany({ where: { id }, data: { locale } }),
      );
    }
    await this.sendVerification(input.email, token);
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
  ): Promise<{ token: string; mfaRequired: boolean }> {
    const rows = await this.prisma.client.$queryRaw<
      {
        user_id: string;
        password_hash: string;
        active: boolean;
        email_verified: boolean;
        mfa_enabled: boolean;
        mfa_at_login: boolean;
      }[]
    >`SELECT * FROM auth_login_lookup(${email})`;
    const user = rows[0];
    const ok = user
      ? await this.passwords.verify(user.password_hash, password)
      : await this.passwords.verifyAgainstDummy(password);
    if (!user || !ok || !user.active) throw new InvalidCredentialsError();
    if (!user.email_verified) throw new EmailNotVerifiedError();

    const token = newToken();
    const opened = await this.prisma.client.$queryRaw<{ pending: boolean }[]>`
      SELECT auth_create_session(${randomUUID()}::uuid, ${user.user_id}::uuid, ${hashToken(token)},
        ${new Date(Date.now() + SESSION_TTL_MS)}::timestamptz, ${userAgent ?? null}, ${user.mfa_enabled && user.mfa_at_login}) AS pending`;
    return { token, mfaRequired: Boolean(opened[0]?.pending) };
  }

  /**
   * Opens a session for a person Google has vouched for, creating or linking the account.
   * The rules are in auth_google_sign_in.
   */
  async googleSignIn(input: {
    sub: string;
    email: string;
    trusted: boolean;
    locale: Locale;
    userAgent: string | undefined;
  }): Promise<{
    result: 'signed_in' | 'mfa_required' | 'use_password' | 'refused';
    token: string;
  }> {
    // For a new or taken-over account: the hash of a secret that is thrown away.
    const passwordHash = await this.passwords.hash(newToken());
    const token = newToken();
    const rows = await this.prisma.client.$queryRaw<
      { result: 'signed_in' | 'mfa_required' | 'use_password' | 'refused' }[]
    >`
      SELECT auth_google_sign_in(${randomUUID()}::uuid, ${input.sub}, ${input.email}, ${input.trusted},
        ${passwordHash}, ${input.locale}, ${randomUUID()}::uuid, ${hashToken(token)},
        ${new Date(Date.now() + SESSION_TTL_MS)}::timestamptz, ${input.userAgent ?? null}) AS result`;
    return { result: rows[0]?.result ?? 'refused', token };
  }

  async resolveSession(token: string): Promise<AuthContext | null> {
    const tokenHash = hashToken(token);
    const rows = await this.prisma.client.$queryRaw<
      {
        session_id: string;
        user_id: string;
        tenant_id: string | null;
        mfa_pending: boolean;
        must_change_password: boolean;
        mfa_skipped: boolean;
      }[]
    >`SELECT * FROM auth_resolve_session(${tokenHash}, ${SESSION_IDLE}::interval)`;
    const row = rows[0];
    return row
      ? {
          sessionId: row.session_id,
          userId: row.user_id,
          tenantId: row.tenant_id,
          tokenHash,
          mfaPending: row.mfa_pending,
          mustChangePassword: row.must_change_password,
          mfaSkipped: row.mfa_skipped,
        }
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

  async completeMfa(tokenHash: string): Promise<boolean> {
    const rows = await this.prisma.client.$queryRaw<{ ok: boolean }[]>`
      SELECT auth_complete_mfa(${tokenHash}) AS ok`;
    return Boolean(rows[0]?.ok);
  }

  /** Mails a reset link if the account exists. Same answer either way. */
  async requestPasswordReset(email: string): Promise<void> {
    const token = newToken();
    const issued = await this.prisma.client.$queryRaw<{ ok: boolean }[]>`
      SELECT auth_issue_reset_token(${email}, ${randomUUID()}::uuid, ${hashToken(token)},
        ${new Date(Date.now() + RESET_TOKEN_TTL_MS)}::timestamptz) AS ok`;
    if (!issued[0]?.ok) return;
    const link = `${this.env.WEB_ORIGIN}/reset-password?token=${encodeURIComponent(token)}`;
    try {
      const locale = await userLocale(this.prisma, email);
      await this.mailer.send({ to: email, ...resetMail(locale, this.env.WEB_ORIGIN, link) });
    } catch (err) {
      this.log.error(`Reset mail failed: ${(err as Error).message}`);
    }
  }

  /** Sets the new password and signs the user out everywhere. */
  async resetPassword(token: string, password: string): Promise<boolean> {
    const passwordHash = await this.passwords.hash(password);
    const rows = await this.prisma.client.$queryRaw<{ user_id: string | null }[]>`
      SELECT auth_reset_password(${hashToken(token)}, ${passwordHash}) AS user_id`;
    return Boolean(rows[0]?.user_id);
  }

  /** False when the current password is wrong. */
  async changePassword(userId: string, current: string, next: string): Promise<boolean> {
    const user = await this.prisma.forUser(userId, (tx) =>
      tx.user.findUniqueOrThrow({ where: { id: userId }, select: { passwordHash: true } }),
    );
    if (!(await this.passwords.verify(user.passwordHash, current))) return false;
    const passwordHash = await this.passwords.hash(next);
    // Only over the password just checked: a manager's reset in between wins.
    const changed = await this.prisma.forUser(userId, (tx) =>
      tx.user.updateMany({
        where: { id: userId, passwordHash: user.passwordHash },
        data: { passwordHash, passwordSet: true, mustChangePassword: false },
      }),
    );
    return changed.count === 1;
  }

  /** False for an account made through Google that has not chosen a password. */
  async hasPassword(userId: string): Promise<boolean> {
    const user = await this.prisma.forUser(userId, (tx) =>
      tx.user.findUniqueOrThrow({ where: { id: userId }, select: { passwordSet: true } }),
    );
    return user.passwordSet;
  }

  /** The first password. False when one was set in the meantime. */
  async setFirstPassword(userId: string, next: string): Promise<boolean> {
    const passwordHash = await this.passwords.hash(next);
    const changed = await this.prisma.forUser(userId, (tx) =>
      tx.user.updateMany({
        where: { id: userId, passwordSet: false },
        data: { passwordHash, passwordSet: true, mustChangePassword: false },
      }),
    );
    return changed.count === 1;
  }

  async revokeAllSessions(userId: string): Promise<void> {
    await this.prisma.client.$executeRaw`SELECT auth_revoke_all_sessions(${userId}::uuid)`;
  }

  async listSessions(tokenHash: string): Promise<SessionRow[]> {
    return this.prisma.client.$queryRaw<
      SessionRow[]
    >`SELECT * FROM auth_list_sessions(${tokenHash})`;
  }

  async revokeOwnSession(tokenHash: string, sessionId: string): Promise<boolean> {
    const rows = await this.prisma.client.$queryRaw<{ ok: boolean }[]>`
      SELECT auth_revoke_own_session(${tokenHash}, ${sessionId}::uuid) AS ok`;
    return Boolean(rows[0]?.ok);
  }

  async revokeOtherSessions(tokenHash: string): Promise<number> {
    const rows = await this.prisma.client.$queryRaw<{ n: number }[]>`
      SELECT auth_revoke_other_sessions(${tokenHash}) AS n`;
    return rows[0]?.n ?? 0;
  }

  private async sendVerification(email: string, token: string): Promise<void> {
    const link = `${this.env.WEB_ORIGIN}/verify-email?token=${encodeURIComponent(token)}`;
    try {
      const locale = await userLocale(this.prisma, email);
      await this.mailer.send({ to: email, ...verificationMail(locale, this.env.WEB_ORIGIN, link) });
    } catch (err) {
      // The account exists; the user can ask for a new link. Never log the token.
      this.log.error(`Verification mail failed: ${(err as Error).message}`);
    }
  }
}
