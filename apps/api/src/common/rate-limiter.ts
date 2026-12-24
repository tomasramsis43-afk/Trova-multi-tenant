import { HttpException, HttpStatus, Injectable } from '@nestjs/common';

/**
 * Fixed-window limiter kept in memory. Good for one API instance; moves to
 * Postgres or Redis when there is more than one (docs/SECURITY.md).
 */
@Injectable()
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  hit(key: string, limit: number, windowMs: number, now = Date.now()): void {
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + windowMs });
      this.sweep(now);
      return;
    }
    entry.count += 1;
    if (entry.count > limit) {
      throw new HttpException(
        { code: 'TOO_MANY_ATTEMPTS', retryAfterSeconds: Math.ceil((entry.resetAt - now) / 1000) },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /** Refuses once the limit is used up, without counting this call. */
  check(key: string, limit: number, now = Date.now()): void {
    const entry = this.hits.get(key);
    if (entry && entry.resetAt > now && entry.count >= limit) {
      this.hit(key, limit, entry.resetAt - now, now);
    }
  }

  reset(key: string): void {
    this.hits.delete(key);
  }

  /** Forget every counter (tests, or an operator reset). */
  clear(): void {
    this.hits.clear();
  }

  private sweep(now: number): void {
    if (this.hits.size < 10_000) return;
    for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
  }
}
