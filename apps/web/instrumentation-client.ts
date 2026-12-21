import * as Sentry from '@sentry/nextjs';
import { sentryOptions } from './instrumentation.shared';

// Errors and sampled tracing only. Session replay is deliberately not added.
if (sentryOptions.dsn) Sentry.init(sentryOptions);

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
