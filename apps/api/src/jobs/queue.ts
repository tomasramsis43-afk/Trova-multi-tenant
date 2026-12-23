import type { Prisma, TenantTx } from '@trova/db';

export interface EnqueueOptions {
  runAt?: Date;
  /** The same key is queued once (e.g. one reminder per company per day). */
  dedupeKey?: string;
  maxAttempts?: number;
}

/**
 * Queue background work inside the caller's transaction, so the job exists only if the
 * business change commits (outbox). The job's company comes from the transaction context.
 */
export async function enqueue(
  tx: TenantTx,
  queue: string,
  payload: Prisma.InputJsonValue,
  opts: EnqueueOptions = {},
): Promise<string | null> {
  const rows = await tx.$queryRaw<{ id: string | null }[]>`
    SELECT jobs_enqueue(${queue}, ${JSON.stringify(payload)}::jsonb, ${opts.runAt ?? null}::timestamptz,
                        ${opts.dedupeKey ?? null}, ${opts.maxAttempts ?? 5}) AS id`;
  return rows[0]?.id ?? null;
}
