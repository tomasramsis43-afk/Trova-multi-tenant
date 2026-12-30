import { type ArgumentsHost, Catch, ConflictException, HttpException } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { captureException } from '@sentry/nestjs';
import { isWriteConflict } from './db-errors.js';

/** 4xx answers are expected behaviour; only 5xx and unhandled errors are reported. */
export function shouldReport(exception: unknown): boolean {
  if (exception instanceof HttpException) return exception.getStatus() >= 500;
  // Body parser and similar Express errors carry their status in statusCode.
  const status = (exception as { statusCode?: unknown } | null)?.statusCode;
  return typeof status !== 'number' || status >= 500;
}

/** The database refuses any write naming a merged patient file, from whichever route. */
export function refusedByDatabase(exception: unknown): unknown {
  if (exception instanceof HttpException) return exception;
  const said = (exception as { message?: unknown } | null)?.message;
  return typeof said === 'string' && said.includes('CLINIC_PATIENT_MERGED')
    ? new ConflictException({ code: 'PATIENT_MERGED' })
    : exception;
}

/** A deadlock or a failed serialization saved nothing: the caller is asked to try again. */
export function answeredByDatabase(exception: unknown): unknown {
  if (exception instanceof HttpException) return exception;
  if (isWriteConflict(exception)) return new ConflictException({ code: 'TRY_AGAIN' });
  return refusedByDatabase(exception);
}

/** Reports to Sentry (a no-op without a DSN), then answers exactly as Nest does by default. */
@Catch()
export class SentryFilter extends BaseExceptionFilter {
  override catch(thrown: unknown, host: ArgumentsHost): void {
    const exception = answeredByDatabase(thrown);
    if (shouldReport(exception)) captureException(exception);
    super.catch(exception, host);
  }
}
