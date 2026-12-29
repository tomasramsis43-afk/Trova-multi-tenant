'use client';

// The sections a user keeps in the top bar, remembered on this device. A pin is only a
// shortcut: what a user may open is decided by lib/nav and, for real, by the server.
import { useCallback, useSyncExternalStore } from 'react';
import type { GroupId, NavGroup } from './nav';

export const MAX_PINS = 5;
const EVENT = 'trova:pins-changed';
const key = (userId: string) => `trova-pins:${userId}`;

/** Used when storage is blocked: the choice then lasts until the page is closed. */
const memory = new Map<string, string>();

function read(userId: string): string | null {
  const kept = memory.get(userId);
  if (kept !== undefined) return kept;
  try {
    return window.localStorage.getItem(key(userId));
  } catch {
    return null;
  }
}

function stored(userId: string): string[] | null {
  try {
    const value: unknown = JSON.parse(read(userId) ?? 'null');
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : null;
  } catch {
    return null;
  }
}

function save(userId: string, ids: string[]): void {
  const raw = JSON.stringify(ids);
  try {
    window.localStorage.setItem(key(userId), raw);
    memory.delete(userId);
  } catch {
    memory.set(userId, raw);
  }
  window.dispatchEvent(new Event(EVENT));
}

// What sets a line of business apart.
const OWN: readonly GroupId[] = [
  'pos',
  'restaurant',
  'manufacturing',
  'projects',
  'maintenance',
  'hotel',
  'school',
  'fleet',
];

/**
 * Four sections after home, leaving out settings and approvals. A company with one or two
 * sections of its own line of business gets those first; one with most of them on keeps the
 * menu's order.
 */
function defaults(groups: NavGroup[]): GroupId[] {
  const rest = groups.filter((g) => !['home', 'settings', 'approvals'].includes(g.id));
  const own = rest.filter((g) => OWN.includes(g.id));
  const ordered = own.length <= 2 ? [...own, ...rest.filter((g) => !own.includes(g))] : rest;
  return ordered.slice(0, 4).map((g) => g.id);
}

/** The pinned sections this user can see now, in the order they were pinned. */
export function pinnedIds(userId: string, groups: NavGroup[], own = false): GroupId[] {
  const chosen = stored(userId) ?? (own ? [] : defaults(groups));
  return chosen
    .map((id) => groups.find((g) => g.id === id && g.id !== 'home')?.id)
    .filter((id) => id !== undefined)
    .slice(0, MAX_PINS);
}

export function togglePin(userId: string, id: GroupId, groups: NavGroup[], own = false): void {
  // Pins hidden for now (another company, a right taken away) stay stored.
  const all = stored(userId) ?? (own ? [] : defaults(groups));
  const shown = pinnedIds(userId, groups, own);
  if (shown.includes(id))
    save(
      userId,
      all.filter((x) => x !== id),
    );
  else if (shown.length < MAX_PINS) save(userId, [...shown, id, ...all.filter(hidden)]);

  function hidden(x: string): boolean {
    return x !== id && !groups.some((g) => g.id === x);
  }
}

function subscribe(changed: () => void): () => void {
  window.addEventListener(EVENT, changed);
  window.addEventListener('storage', changed);
  return () => {
    window.removeEventListener(EVENT, changed);
    window.removeEventListener('storage', changed);
  };
}

/** `own`: only what the user pinned, without the usual first choice (a company with tabs). */
export function usePins(userId: string, groups: NavGroup[], own = false) {
  // The stored text is the snapshot, so a change made before we listen is not lost.
  useSyncExternalStore(
    subscribe,
    () => read(userId),
    () => null,
  );
  const toggle = useCallback(
    (id: GroupId) => togglePin(userId, id, groups, own),
    [userId, groups, own],
  );
  return { pins: pinnedIds(userId, groups, own), toggle };
}
