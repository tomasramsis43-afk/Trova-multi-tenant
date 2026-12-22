/**
 * Removes personal and tenant data before anything leaves for Sentry: bodies, cookies,
 * headers, query strings (they can carry reset tokens) and email addresses.
 * apps/web/instrumentation.shared.ts holds the web copy of these rules.
 */
import type { Breadcrumb, ErrorEvent } from '@sentry/nestjs';

const QUERY_IN_TEXT = /[?#][^\s"'<>?#]*=[^\s"'<>]*/g;
const EMAIL = /[^\s"'<>()/:=]+@[^\s"'<>()/:=]+\.[a-z]{2,}/gi;
// Unsubscribe links carry their token in the path.
const PATH_TOKEN = /(\/(?:u|public\/unsubscribe)\/)[A-Za-z0-9_-]{43}/g;
const SECRET_KEY = /query$|fragment|header|cookie|body|client\.address|client_ip|^user\./i;

const scrubText = (s: string) =>
  s.replace(PATH_TOKEN, '$1[token]').replace(QUERY_IN_TEXT, '').replace(EMAIL, '[email]');
const stripUrl = (url: string) => url.split(/[?#]/)[0]!.replace(PATH_TOKEN, '$1[token]');

export function scrubEvent(event: ErrorEvent): ErrorEvent {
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

export function scrubBreadcrumb(crumb: Breadcrumb): Breadcrumb | null {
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

export function scrubSpan<T extends { name: string; attributes?: Record<string, unknown> }>(
  span: T,
): T {
  span.name = scrubText(span.name);
  const attributes = span.attributes ?? {};
  for (const [key, value] of Object.entries(attributes)) {
    if (SECRET_KEY.test(key)) delete attributes[key];
    else if (typeof value === 'string') attributes[key] = scrubText(value);
  }
  return span;
}
