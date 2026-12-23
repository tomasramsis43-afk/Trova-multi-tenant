// The language kept on the user's account (users.locale). The device keeps its own copy in
// localStorage, which is all there is before sign-in and with a server that has no column.

import { api } from '../api';
import { englishUi, type Lang } from './index';

/** What was picked while signed in during this visit: newer than a session already read. */
let picked: { userId: string; lang: Lang } | null = null;

/** The account's language, or null when there is none to apply. */
export function accountLanguage(user: { id: string; locale?: Lang | null }): Lang | null {
  if (!englishUi()) return null;
  if (picked?.userId === user.id) return picked.lang;
  return user.locale === 'ar' || user.locale === 'en' ? user.locale : null;
}

export function saveAccountLanguage(userId: string, lang: Lang): void {
  picked = { userId, lang };
  // Nothing to tell the user: the device already has the choice, and an older server
  // without the route answers 404.
  api('/v1/me/locale', { method: 'PUT', body: { locale: lang } }).catch(() => undefined);
}

/** Tests only. */
export function forgetPickedLanguage(): void {
  picked = null;
}
