import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { createPrismaClient, withTenant, type PrismaClient, type TenantTx } from '@trova/db';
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

  async ping(): Promise<void> {
    await this.client.$queryRaw`SELECT 1`;
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.$disconnect();
  }
}
