import { type ArgumentsHost, Catch, HttpException } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { captureException } from '@sentry/nestjs';

/** 4xx answers are expected behaviour; only 5xx and unhandled errors are reported. */
export function shouldReport(exception: unknown): boolean {
  if (exception instanceof HttpException) return exception.getStatus() >= 500;
  // Body parser and similar Express errors carry their status in statusCode.
  const status = (exception as { statusCode?: unknown } | null)?.statusCode;
  return typeof status !== 'number' || status >= 500;
}

/** Reports to Sentry (a no-op without a DSN), then answers exactly as Nest does by default. */
@Catch()
export class SentryFilter extends BaseExceptionFilter {
  override catch(exception: unknown, host: ArgumentsHost): void {
    if (shouldReport(exception)) captureException(exception);
    super.catch(exception, host);
  }
}
