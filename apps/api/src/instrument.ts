// Loaded before the app (node --import, and first in main.ts). Without SENTRY_DSN nothing starts.
import * as Sentry from '@sentry/nestjs';
import { scrubBreadcrumb, scrubEvent, scrubSpan } from './common/sentry-scrub.js';

if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV ?? 'development',
    tracesSampleRate: 0.1,
    // Sentry's module hook doubles start-up CPU on the small host. Errors are still reported;
    // only the automatic database and framework spans are lost.
    enableRuntimeChannelInjection: false,
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
      genAI: { inputs: false, outputs: false },
    },
    beforeSend: scrubEvent,
    beforeBreadcrumb: scrubBreadcrumb,
    beforeSendSpan: scrubSpan,
  });
}
