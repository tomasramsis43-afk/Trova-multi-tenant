import type { TenantTx } from '@trova/db';
import { Injectable, Logger } from '@nestjs/common';
import { captureException } from '@sentry/nestjs';
import { PrismaService } from '../database/prisma.service.js';
import type { Provider } from './switch.js';

export interface OutsideRequest {
  tenantId: string;
  /** Paymob has no per-company switch: Trova is the merchant. */
  provider: Provider | 'paymob';
  /** What was asked for, in our own words. Shown in the call log. */
  operation: string;
  /** Our document number, so a person can find the call. */
  reference?: string;
  url: string;
  /** POST unless said otherwise. */
  method?: 'GET';
  headers: Record<string, string>;
  /** Sent as JSON. */
  body?: unknown;
  /** Sent as a web form instead of JSON. */
  form?: Record<string, string>;
  /** Answers above 299 that are still an answer, not a refusal. */
  alsoOk?: number[];
}

export interface OutsideAnswer {
  status: number;
  json: Record<string, unknown>;
}

/** No usable answer (network, timeout, their server is down): the same call may work later. */
export class OutsideUnavailable extends Error {}

const TIMEOUT_MS = 10_000;

/**
 * The one way out to other systems. Every call has a time limit and leaves a line in the
 * company's call log, which never holds what was sent, keys or passwords.
 */
@Injectable()
export class OutsideCallService {
  private readonly log = new Logger('OutsideCall');
  /** Tests put a made-up service here. */
  fetcher: typeof fetch = (...args) => fetch(...args);

  constructor(private readonly prisma: PrismaService) {}

  /** Never call this inside a database transaction. */
  async call(r: OutsideRequest): Promise<OutsideAnswer> {
    const started = Date.now();
    let status: number | null = null;
    let json: Record<string, unknown> | null = null;
    try {
      const res = await this.fetcher(r.url, {
        method: r.method ?? 'POST',
        headers: {
          ...(r.method === 'GET'
            ? {}
            : {
                'Content-Type': r.form ? 'application/x-www-form-urlencoded' : 'application/json',
              }),
          Accept: 'application/json',
          ...r.headers,
        },
        body: r.form
          ? new URLSearchParams(r.form).toString()
          : r.body === undefined
            ? undefined
            : JSON.stringify(r.body),
        // Credentials must not follow a redirect to another address.
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      status = res.status;
      json = parse(await res.text());
    } catch (err) {
      this.log.warn(`${r.provider} ${r.operation}: ${(err as Error).name}`);
    }
    const down = status === null || status >= 500 || status === 429;
    const ok = status !== null && (status < 300 || (r.alsoOk ?? []).includes(status));
    await this.prisma
      .forTenant(r.tenantId, (tx) =>
        tx.integrationCall.create({
          data: {
            tenantId: r.tenantId,
            provider: r.provider,
            operation: r.operation,
            reference: r.reference ?? null,
            httpStatus: status,
            outcome: down ? 'unavailable' : ok ? 'ok' : 'refused',
            durationMs: Date.now() - started,
          },
          select: { id: true },
        }),
      )
      // Losing a log line must not lose the answer.
      .catch((err: unknown) => captureException(err));
    if (down || status === null) {
      throw new OutsideUnavailable(`${r.provider} ${r.operation}: ${status ?? 'no answer'}`);
    }
    return { status, json: json ?? {} };
  }
}

/** The company's call log, newest first. */
export async function recentCalls(tx: TenantTx, provider: Provider, limit: number) {
  return tx.integrationCall.findMany({
    where: { provider },
    orderBy: [{ at: 'desc' }, { id: 'desc' }],
    take: limit,
    select: {
      id: true,
      operation: true,
      reference: true,
      httpStatus: true,
      outcome: true,
      durationMs: true,
      at: true,
    },
  });
}

function parse(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
