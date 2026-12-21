import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import {
  createPrismaClient,
  withContext,
  withTenant,
  type PrismaClient,
  type RequestContext,
  type TenantTx,
  type TxOptions,
} from '@trova/db';
import { ENV, type Env } from '../config/env.js';

@Injectable()
export class PrismaService implements OnModuleDestroy {
  readonly client: PrismaClient;

  constructor(@Inject(ENV) env: Env) {
    this.client = createPrismaClient(env.DATABASE_URL);
  }

  /** The only way services touch tenant data. */
  forTenant<T>(tenantId: string, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return withTenant(this.client, tenantId, fn);
  }

  /** A signed-in user with or without an active company. */
  forContext<T>(
    ctx: RequestContext,
    fn: (tx: TenantTx) => Promise<T>,
    options?: TxOptions,
  ): Promise<T> {
    return withContext(this.client, ctx, fn, options);
  }

  /** The user's own row and memberships, across companies. */
  forUser<T>(userId: string, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return withContext(this.client, { userId }, fn);
  }

  async ping(): Promise<void> {
    await this.client.$queryRaw`SELECT 1`;
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.$disconnect();
  }
}
