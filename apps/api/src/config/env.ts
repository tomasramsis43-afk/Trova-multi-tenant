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
    // Background job worker inside the API process (docs/ARCHITECTURE.md).
    JOBS_WORKER: z.enum(['on', 'off']).default('on'),
    MAIL_FROM: z.string().default('Trova <no-reply@localhost>'),
    // Marketing mail shares the sender's quota with sign-up and reset messages.
    MARKETING_EMAILS_PER_DAY: z.coerce.number().int().min(0).max(100_000).default(50),
    // All companies together. Keeps room in the sender's quota for sign-up and reset mail.
    MARKETING_PLATFORM_PER_DAY: z.coerce.number().int().min(0).max(1_000_000).default(60),
    FIELD_ENCRYPTION_KEY: z.string().default(''),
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
