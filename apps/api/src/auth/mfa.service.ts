import { randomBytes } from 'node:crypto';
import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { CryptoBox } from '../common/crypto-box.js';
import { hashToken } from '../common/tokens.js';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { PasswordService } from './password.service.js';
import { loginName } from './staff.js';
import { newTotpSecret, otpauthUri, verifyTotp } from './totp.js';

const BACKUP_CODE_COUNT = 10;

export class MfaStateError extends Error {}

function normaliseBackup(code: string): string {
  return code
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function newBackupCode(): string {
  const raw = randomBytes(5).toString('hex'); // 10 hex chars
  return `${raw.slice(0, 5)}-${raw.slice(5)}`;
}

@Injectable()
export class MfaService {
  private readonly box: CryptoBox | null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    @Inject(ENV) env: Env,
  ) {
    this.box = env.FIELD_ENCRYPTION_KEY ? new CryptoBox(env.FIELD_ENCRYPTION_KEY) : null;
  }

  private requireBox(): CryptoBox {
    if (!this.box) throw new ServiceUnavailableException({ code: 'MFA_NOT_CONFIGURED' });
    return this.box;
  }

  /** Step 1: a new secret, stored encrypted but not active until a code confirms it. */
  async setup(userId: string): Promise<{ secret: string; otpauthUri: string }> {
    const box = this.requireBox();
    return this.prisma.forUser(userId, async (tx) => {
      const user = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: { email: true, mfaEnabledAt: true },
      });
      if (user.mfaEnabledAt) throw new MfaStateError('already enabled');
      const secret = newTotpSecret();
      await tx.user.update({
        where: { id: userId },
        data: { mfaSecretEnc: box.encrypt(secret) },
        select: { id: true },
      });
      return { secret, otpauthUri: otpauthUri(secret, loginName(user.email)) };
    });
  }

  /** Step 2: a valid code turns MFA on and returns backup codes, shown only this once. */
  async enable(userId: string, code: string): Promise<{ backupCodes: string[] }> {
    const box = this.requireBox();
    return this.prisma.forUser(userId, async (tx) => {
      const user = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: { mfaSecretEnc: true, mfaEnabledAt: true },
      });
      if (user.mfaEnabledAt || !user.mfaSecretEnc) throw new MfaStateError('no pending setup');
      const step = verifyTotp(box.decrypt(user.mfaSecretEnc), code);
      if (step === null) return { backupCodes: [] };
      const codes = Array.from({ length: BACKUP_CODE_COUNT }, newBackupCode);
      await tx.mfaBackupCode.deleteMany({ where: { userId } });
      await tx.mfaBackupCode.createMany({
        data: codes.map((c) => ({ userId, codeHash: hashToken(normaliseBackup(c)) })),
      });
      await tx.user.update({
        where: { id: userId },
        data: { mfaEnabledAt: new Date(), mfaLastStep: BigInt(step), mfaAtLogin: true },
        select: { id: true },
      });
      return { backupCodes: codes };
    });
  }

  /** A TOTP code (each time step accepted once) or an unused backup code. */
  async check(userId: string, code: string): Promise<boolean> {
    const box = this.requireBox();
    return this.prisma.forUser(userId, async (tx) => {
      const user = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: { mfaSecretEnc: true, mfaEnabledAt: true, mfaLastStep: true },
      });
      if (!user.mfaEnabledAt || !user.mfaSecretEnc) return false;
      const step = verifyTotp(box.decrypt(user.mfaSecretEnc), code);
      if (step !== null) {
        if (user.mfaLastStep !== null && BigInt(step) <= user.mfaLastStep) return false;
        await tx.user.update({
          where: { id: userId },
          data: { mfaLastStep: BigInt(step) },
          select: { id: true },
        });
        return true;
      }
      const used = await tx.mfaBackupCode.updateMany({
        where: { userId, codeHash: hashToken(normaliseBackup(code)), usedAt: null },
        data: { usedAt: new Date() },
      });
      return used.count === 1;
    });
  }

  /** The password and a current code, before the second factor is loosened or removed. */
  private async confirm(userId: string, password: string, code: string): Promise<string | null> {
    const hash = await this.prisma.forUser(userId, (tx) =>
      tx.user.findUniqueOrThrow({ where: { id: userId }, select: { passwordHash: true } }),
    );
    if (!(await this.passwords.verify(hash.passwordHash, password))) return null;
    return (await this.check(userId, code)) ? hash.passwordHash : null;
  }

  async setAtLogin(userId: string, password: string, code: string, ask: boolean): Promise<boolean> {
    const passwordHash = await this.confirm(userId, password, code);
    if (!passwordHash) return false;
    // Only over the password just checked: a reset in between keeps the code asked.
    const saved = await this.prisma.forUser(userId, (tx) =>
      tx.user.updateMany({ where: { id: userId, passwordHash }, data: { mfaAtLogin: ask } }),
    );
    return saved.count === 1;
  }

  /** Turning MFA off needs the password and a current code. */
  async disable(userId: string, password: string, code: string): Promise<boolean> {
    if (!(await this.confirm(userId, password, code))) return false;
    await this.prisma.forUser(userId, async (tx) => {
      await tx.mfaBackupCode.deleteMany({ where: { userId } });
      await tx.user.update({
        where: { id: userId },
        data: { mfaEnabledAt: null, mfaSecretEnc: null, mfaLastStep: null },
        select: { id: true },
      });
    });
    return true;
  }
}
