'use client';

// The cart lives in the visitor's browser, one per site. Storage may hold garbage or be
// blocked altogether; then the cart lasts as long as the page does.

import { useMemo, useSyncExternalStore } from 'react';
import { isUuid } from './safe';

export interface CartLine {
  productId: string;
  qty: number;
}

export const MAX_QTY = 999;
export const MAX_LINES = 50;

const cartKey = (slug: string) => `st-cart:${slug}`;
const orderKey = (slug: string) => `st-order-key:${slug}`;

/** Values storage refused to take. */
const memory = new Map<string, string>();
const listeners = new Set<() => void>();

function read(key: string): string | null {
  const held = memory.get(key);
  if (held !== undefined) return held;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
    memory.delete(key);
  } catch {
    memory.set(key, value);
  }
  for (const l of listeners) l();
}

const clampQty = (n: number) => Math.min(MAX_QTY, Math.max(1, Math.trunc(n)));

export function parseCart(raw: string | null): CartLine[] {
  let data: unknown;
  try {
    data = JSON.parse(raw ?? '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const byId = new Map<string, number>();
  for (const l of data as Partial<CartLine>[]) {
    if (!l || typeof l.productId !== 'string' || !isUuid(l.productId)) continue;
    if (typeof l.qty !== 'number' || !Number.isFinite(l.qty) || l.qty < 1) continue;
    if (!byId.has(l.productId) && byId.size >= MAX_LINES) continue;
    byId.set(l.productId, clampQty((byId.get(l.productId) ?? 0) + l.qty));
  }
  return [...byId].map(([productId, qty]) => ({ productId, qty }));
}

export const readCart = (slug: string) => parseCart(read(cartKey(slug)));
const save = (slug: string, lines: CartLine[]) => write(cartKey(slug), JSON.stringify(lines));

/** False when the cart already holds as many different products as an order may. */
export function addToCart(slug: string, productId: string, qty = 1, max = MAX_QTY): boolean {
  const lines = readCart(slug);
  const line = lines.find((l) => l.productId === productId);
  if (line) line.qty = clampQty(Math.min(max, line.qty + qty));
  else if (lines.length >= MAX_LINES) return false;
  else lines.push({ productId, qty: clampQty(Math.min(max, qty)) });
  save(slug, lines);
  return true;
}

export function setQty(slug: string, productId: string, qty: number): void {
  save(
    slug,
    readCart(slug).map((l) => (l.productId === productId ? { ...l, qty: clampQty(qty) } : l)),
  );
}

export const removeFromCart = (slug: string, productId: string) =>
  save(
    slug,
    readCart(slug).filter((l) => l.productId !== productId),
  );

export const clearCart = (slug: string) => save(slug, []);

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

/** Null on the server and during hydration, when the cart is not known yet. */
export function useCart(slug: string): CartLine[] | null {
  const raw = useSyncExternalStore(
    subscribe,
    () => read(cartKey(slug)) ?? '[]',
    () => null,
  );
  return useMemo(() => (raw === null ? null : parseCart(raw)), [raw]);
}

function newUuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** One key per order attempt, kept until it succeeds so a retry never orders twice. */
export function attemptKey(slug: string): string {
  const held = read(orderKey(slug));
  if (held && isUuid(held)) return held;
  const key = newUuid();
  write(orderKey(slug), key);
  return key;
}

export const endAttempt = (slug: string) => write(orderKey(slug), '');
