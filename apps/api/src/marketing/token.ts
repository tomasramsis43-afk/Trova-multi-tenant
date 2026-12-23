import { createHmac } from 'node:crypto';

/**
 * The unsubscribe token of one message. Derived, not stored: writing the same message again
 * (a retry, a WhatsApp chat reopened) gives the same link, so one already delivered works.
 */
export function unsubscribeToken(key: string, recipientId: string): string {
  return createHmac('sha256', key || 'development-only')
    .update(`marketing-unsubscribe:${recipientId}`)
    .digest('base64url');
}
