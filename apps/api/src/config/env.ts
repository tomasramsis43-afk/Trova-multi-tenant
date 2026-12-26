import { z } from 'zod';

/** All configuration comes from the environment and is validated at startup. */
const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    API_PORT: z.coerce.number().int().positive().default(4000),
    DATABASE_URL: z.string().url(),
    WEB_ORIGIN: z.string().url().default('http://localhost:3000'),
    TROVA_SITE_ORIGIN: z.union([z.string().url(), z.literal('')]).default(''),
    RESEND_API_KEY: z.string().default(''),
    // All attachments of one company together.
    ATTACHMENTS_COMPANY_MAX_BYTES: z.coerce
      .number()
      .int()
      .min(0)
      .default(200 * 1024 * 1024),
    // Background job worker inside the API process (docs/ARCHITECTURE.md).
    JOBS_WORKER: z.enum(['on', 'off']).default('on'),
    MAIL_FROM: z.string().default('Trova <no-reply@localhost>'),
    // Marketing mail shares the sender's quota with sign-up and reset messages.
    MARKETING_EMAILS_PER_DAY: z.coerce.number().int().min(0).max(100_000).default(50),
    // All companies together. Keeps room in the sender's quota for sign-up and reset mail.
    MARKETING_PLATFORM_PER_DAY: z.coerce.number().int().min(0).max(1_000_000).default(60),
    FIELD_ENCRYPTION_KEY: z.string().default(''),
    // Sign in with Google. Either one missing = off (docs/AUTHENTICATION.md).
    GOOGLE_CLIENT_ID: z.string().trim().default(''),
    GOOGLE_CLIENT_SECRET: z.string().trim().default(''),
    // Which ZATCA environments may be called (comma list of sandbox, simulation, production).
    // Empty: e-invoicing cannot be connected and nothing is ever sent.
    ZATCA_ENVIRONMENTS: z
      .string()
      .default('')
      .transform((v) => v.split(',').flatMap((e) => e.trim() || []))
      .pipe(z.array(z.enum(['sandbox', 'simulation', 'production']))),
    // Same for the Egyptian authority. Only its test environment ("preprod") is supported:
    // production needs signed documents (docs/COMPLIANCE.md).
    ETA_ENVIRONMENTS: z
      .string()
      .default('')
      .transform((v) => v.split(',').flatMap((e) => e.trim() || []))
      .pipe(z.array(z.enum(['preprod']))),
    // Paymob (subscription payments). One account per country. Empty = card payment is off.
    // docs/PAYMENT_SYSTEM.md lists what to do before filling these in.
    PAYMOB_SA_SECRET_KEY: z.string().default(''),
    PAYMOB_SA_PUBLIC_KEY: z.string().default(''),
    PAYMOB_SA_HMAC_SECRET: z.string().default(''),
    PAYMOB_SA_API_KEY: z.string().default(''),
    PAYMOB_SA_INTEGRATION_IDS: z.string().default(''),
    PAYMOB_EG_SECRET_KEY: z.string().default(''),
    PAYMOB_EG_PUBLIC_KEY: z.string().default(''),
    PAYMOB_EG_HMAC_SECRET: z.string().default(''),
    PAYMOB_EG_API_KEY: z.string().default(''),
    PAYMOB_EG_INTEGRATION_IDS: z.string().default(''),
    // Live keys (real money) are refused unless this is on.
    PAYMOB_LIVE: z.enum(['on', 'off']).default('off'),
    // With test keys anyone could "pay" with a test card, so only these companies (ids,
    // comma separated) are offered payment while the keys are test keys.
    PAYMOB_TEST_COMPANIES: z.string().default(''),
    // Shared with the web app, so the API can trust the client address it reports.
    PROXY_SHARED_SECRET: z.union([z.string().min(32), z.literal('')]).optional(),
  })
  .superRefine((env, ctx) => {
    if (env.FIELD_ENCRYPTION_KEY && Buffer.from(env.FIELD_ENCRYPTION_KEY, 'base64').length !== 32) {
      ctx.addIssue({
        code: 'custom',
        path: ['FIELD_ENCRYPTION_KEY'],
        message: 'must be 32 bytes, base64',
      });
    }
    if (env.NODE_ENV === 'production' && !env.FIELD_ENCRYPTION_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['FIELD_ENCRYPTION_KEY'],
        message: 'required in production',
      });
    }
    for (const region of ['SA', 'EG'] as const) {
      const keys = (
        ['SECRET_KEY', 'PUBLIC_KEY', 'HMAC_SECRET', 'API_KEY', 'INTEGRATION_IDS'] as const
      ).map((k) => `PAYMOB_${region}_${k}` as const);
      if (keys.every((k) => !env[k])) continue;
      for (const k of keys) {
        if (!env[k])
          ctx.addIssue({ code: 'custom', path: [k], message: 'set all of the region or none' });
      }
      const ids = env[`PAYMOB_${region}_INTEGRATION_IDS`];
      if (ids && !/^\s*\d+(\s*,\s*\d+)*\s*$/.test(ids)) {
        ctx.addIssue({
          code: 'custom',
          path: [`PAYMOB_${region}_INTEGRATION_IDS`],
          message: 'numbers separated by commas',
        });
      }
      // Both keys must be test keys, or live payment must be allowed on purpose.
      for (const k of [`PAYMOB_${region}_SECRET_KEY`, `PAYMOB_${region}_PUBLIC_KEY`] as const) {
        if (env[k] && !env[k].includes('_test_') && env.PAYMOB_LIVE !== 'on') {
          ctx.addIssue({ code: 'custom', path: [k], message: 'live keys need PAYMOB_LIVE=on' });
        }
      }
    }
    if (env.NODE_ENV === 'production' && !env.RESEND_API_KEY) {
      ctx.addIssue({ code: 'custom', path: ['RESEND_API_KEY'], message: 'required in production' });
    }
  });

export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => i.path.join('.')).join(', ');
    throw new Error(`Invalid environment configuration: ${fields}`);
  }
  return parsed.data;
}

export const ENV = Symbol('ENV');
