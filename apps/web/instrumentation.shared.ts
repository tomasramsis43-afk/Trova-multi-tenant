/**
 * Sentry settings shared by the browser and the Next.js server. Nothing personal leaves:
 * no bodies, cookies, headers, query strings (they can carry reset tokens) or email addresses.
 * The rules mirror apps/api/src/common/sentry-scrub.ts.
 */
import type { Breadcrumb, ErrorEvent } from '@sentry/nextjs';

const QUERY_IN_TEXT = /[?#][^\s"'<>?#]*=[^\s"'<>]*/g;
const EMAIL = /[^\s"'<>()/:=]+@[^\s"'<>()/:=]+\.[a-z]{2,}/gi;
// Unsubscribe links carry their token in the path.
const PATH_TOKEN = /(\/(?:u|public\/unsubscribe)\/)[A-Za-z0-9_-]{43}/g;
const SECRET_KEY = /query$|fragment|header|cookie|body|client\.address|client_ip|^user\./i;

const scrubText = (s: string) =>
  s.replace(PATH_TOKEN, '$1[token]').replace(QUERY_IN_TEXT, '').replace(EMAIL, '[email]');
const stripUrl = (url: string) => url.split(/[?#]/)[0]!.replace(PATH_TOKEN, '$1[token]');

function scrubEvent(event: ErrorEvent): ErrorEvent {
  delete event.user;
  delete event.extra;
  if (event.request) {
    const { url, method } = event.request;
    event.request = { ...(method && { method }), ...(url && { url: stripUrl(url) }) };
  }
  if (event.message) event.message = scrubText(event.message);
  for (const ex of event.exception?.values ?? []) {
    if (ex.value) ex.value = scrubText(ex.value);
  }
  return event;
}

function scrubBreadcrumb(crumb: Breadcrumb): Breadcrumb | null {
  // Console output and clicked elements' labels can hold anything, so they are dropped.
  if (crumb.category === 'console' || crumb.category?.startsWith('ui.')) return null;
  if (crumb.message) crumb.message = scrubText(crumb.message);
  if (crumb.data) {
    const data: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(crumb.data)) {
      if (SECRET_KEY.test(key)) continue;
      data[key] = typeof value === 'string' ? stripUrl(scrubText(value)) : value;
    }
    crumb.data = data;
  }
  return crumb;
}

function scrubSpan<T extends { name: string; attributes?: Record<string, unknown> }>(span: T): T {
  span.name = scrubText(span.name);
  const attributes = span.attributes ?? {};
  for (const [key, value] of Object.entries(attributes)) {
    if (SECRET_KEY.test(key)) delete attributes[key];
    else if (typeof value === 'string') attributes[key] = scrubText(value);
  }
  return span;
}

export const sentryOptions = {
  // Unset DSN: callers skip Sentry.init, so the SDK stays off.
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  environment: process.env.NODE_ENV,
  tracesSampleRate: 0.1,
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
};
