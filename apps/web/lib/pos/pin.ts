import { toBase64 } from './device';

/**
 * The cashier's screen lock. It works offline and stops someone walking up to an open till.
 * It is not a login: the server checks the signed-in session and the device key, not the PIN.
 */
export interface PinRecord {
  salt: string;
  hash: string;
}

const ITERATIONS = 210_000;

async function derive(pin: string, salt: Uint8Array<ArrayBuffer>): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS },
    key,
    256,
  );
  return toBase64(new Uint8Array(bits));
}

export async function hashPin(pin: string): Promise<PinRecord> {
  if (!/^\d{4,6}$/.test(pin)) throw new Error('PIN_INVALID');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { salt: toBase64(salt), hash: await derive(pin, salt) };
}

export async function verifyPin(pin: string, record: PinRecord): Promise<boolean> {
  const salt = Uint8Array.from(atob(record.salt), (c) => c.charCodeAt(0));
  return (await derive(pin, salt)) === record.hash;
}
