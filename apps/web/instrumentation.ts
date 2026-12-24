import * as Sentry from '@sentry/nextjs';
import { sentryOptions } from './instrumentation.shared';

export function register() {
  // Runtime injection does not work in the deployed bundle and slows the /v1 proxy's cold start.
  if (sentryOptions.dsn) Sentry.init({ ...sentryOptions, enableRuntimeChannelInjection: false });
}

export const onRequestError = Sentry.captureRequestError;
