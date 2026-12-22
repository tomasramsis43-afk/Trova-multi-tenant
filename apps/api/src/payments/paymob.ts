import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { Env } from '../config/env.js';

export type Region = 'SA' | 'EG';
export const REGIONS: readonly Region[] = ['SA', 'EG'];
export const REGION_CURRENCY: Record<Region, string> = { SA: 'SAR', EG: 'EGP' };

// The API and the hosted payment page of each country (developers.paymob.com).
const HOSTS: Record<Region, { api: string; checkout: string }> = {
  SA: { api: 'https://ksa.paymob.com', checkout: 'https://ksa.checkout.paymob.com/' },
  EG: { api: 'https://accept.paymob.com', checkout: 'https://eg.checkout.paymob.com/' },
};

export interface PaymobAccount {
  region: Region;
  secretKey: string;
  publicKey: string;
  hmacSecret: string;
  apiKey: string;
  integrationIds: number[];
  isTest: boolean;
  api: string;
  checkout: string;
}

/** The country's account, or null while its keys are not set (payment is then off). */
export function paymobAccount(env: Env, region: Region): PaymobAccount | null {
  const secretKey = env[`PAYMOB_${region}_SECRET_KEY`];
  if (!secretKey) return null;
  return {
    region,
    secretKey,
    publicKey: env[`PAYMOB_${region}_PUBLIC_KEY`],
    hmacSecret: env[`PAYMOB_${region}_HMAC_SECRET`],
    apiKey: env[`PAYMOB_${region}_API_KEY`],
    integrationIds: env[`PAYMOB_${region}_INTEGRATION_IDS`].split(',').map((v) => Number(v.trim())),
    isTest: secretKey.includes('_test_'),
    ...HOSTS[region],
  };
}

/** Test cards are public, so test keys serve only the companies named for testing. */
export function mayPay(env: Env, account: PaymobAccount, tenantId: string): boolean {
  if (!account.isTest) return true;
  return env.PAYMOB_TEST_COMPANIES.split(',').some((id) => id.trim() === tenantId);
}

/** What a callback or a status check says about one transaction. */
export interface Transaction {
  id: string;
  orderId: string;
  amountCents: number;
  currency: string;
  integrationId: number;
  success: boolean;
  pending: boolean;
  errorOccured: boolean;
  isRefunded: boolean;
  isVoided: boolean;
  isAuth: boolean;
  hasParent: boolean;
  /** How much of it went back, when Paymob says. Not covered by the signature. */
  refundedCents: number | null;
}

// The signature joins values with nothing between them, so a value of another type could be
// left out of the signed text and still be read. A callback must have exactly these types.
const CALLBACK = z.object({
  id: z.number().int().positive(),
  amount_cents: z.number().int().nonnegative(),
  created_at: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/),
  currency: z.string().regex(/^[A-Z]{3}$/),
  error_occured: z.boolean(),
  has_parent_transaction: z.boolean(),
  integration_id: z.number().int().positive(),
  is_3d_secure: z.boolean(),
  is_auth: z.boolean(),
  is_capture: z.boolean(),
  is_refunded: z.boolean(),
  is_standalone_payment: z.boolean(),
  is_voided: z.boolean(),
  order: z.object({ id: z.number().int().positive() }),
  owner: z.number().int().nonnegative(),
  pending: z.boolean(),
  source_data: z.object({ pan: z.string(), sub_type: z.string(), type: z.string() }),
  success: z.boolean(),
});

export const isWellFormed = (obj: unknown): boolean => CALLBACK.safeParse(obj).success;

/** A successful charge of its own: the only thing that can pay an order. */
export const claimsPayment = (t: Transaction): boolean =>
  t.success &&
  !t.pending &&
  !t.errorOccured &&
  !t.isRefunded &&
  !t.isVoided &&
  !t.hasParent &&
  !t.isAuth;

type Json = Record<string, unknown>;
const record = (v: unknown): Json =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {};
const text = (v: unknown): string =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';

export function readTransaction(obj: unknown): Transaction | null {
  const t = record(obj);
  const id = text(t.id);
  const orderId = text(record(t.order).id ?? t.order);
  const amountCents = Number(t.amount_cents);
  if (!id || !orderId || !Number.isSafeInteger(amountCents)) return null;
  const flag = (v: unknown) => text(v) === 'true';
  return {
    id,
    orderId,
    amountCents,
    currency: text(t.currency),
    integrationId: Number(t.integration_id),
    success: flag(t.success),
    pending: flag(t.pending),
    errorOccured: flag(t.error_occured),
    isRefunded: flag(t.is_refunded),
    isVoided: flag(t.is_voided),
    isAuth: flag(t.is_auth),
    hasParent: flag(t.has_parent_transaction),
    refundedCents: Number(t.refunded_amount_cents) || null,
  };
}

/**
 * The signature of a transaction callback: these fields, in this order, joined with nothing
 * between them, HMAC-SHA512 with the account's HMAC secret, in hex.
 */
export function signTransaction(obj: unknown, secret: string): string {
  const t = record(obj);
  const source = record(t.source_data);
  const joined = [
    t.amount_cents,
    t.created_at,
    t.currency,
    t.error_occured,
    t.has_parent_transaction,
    t.id,
    t.integration_id,
    t.is_3d_secure,
    t.is_auth,
    t.is_capture,
    t.is_refunded,
    t.is_standalone_payment,
    t.is_voided,
    record(t.order).id,
    t.owner,
    t.pending,
    source.pan,
    source.sub_type,
    source.type,
    t.success,
  ]
    .map(text)
    .join('');
  return createHmac('sha512', secret).update(joined).digest('hex');
}

export function signedBy(obj: unknown, hmac: string, secret: string): boolean {
  const want = Buffer.from(signTransaction(obj, secret));
  const got = Buffer.from(hmac.toLowerCase());
  return want.length === got.length && timingSafeEqual(want, got);
}
