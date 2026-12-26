import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { safeEqual } from '../common/tokens.js';
import { ENV, type Env } from '../config/env.js';

const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

/** A sign-in Google did not vouch for. The reason is short and safe to log. */
export class GoogleError extends Error {}

const TokenAnswer = z.object({ id_token: z.string().max(10_000) });

const Claims = z.object({
  iss: z.enum(['https://accounts.google.com', 'accounts.google.com']),
  aud: z.string(),
  azp: z.string().optional(),
  exp: z.number(),
  nonce: z.string(),
  sub: z.string().min(1).max(255),
  email: z.string().trim().toLowerCase().email().max(254),
  email_verified: z.union([z.literal(true), z.literal('true')]),
  hd: z.string().optional(),
});

export interface GoogleIdentity {
  sub: string;
  email: string;
  /** Google runs the mailbox itself, so its word on who holds the address is final. */
  trusted: boolean;
}

/** Talks to Google and checks what it answers (authorization code with PKCE). */
@Injectable()
export class GoogleClient {
  constructor(@Inject(ENV) private readonly env: Env) {}

  get enabled(): boolean {
    return Boolean(this.env.GOOGLE_CLIENT_ID && this.env.GOOGLE_CLIENT_SECRET);
  }

  authorizeUrl(input: {
    redirectUri: string;
    state: string;
    nonce: string;
    challenge: string;
  }): string {
    const query = new URLSearchParams({
      client_id: this.env.GOOGLE_CLIENT_ID,
      redirect_uri: input.redirectUri,
      response_type: 'code',
      scope: 'openid email',
      prompt: 'select_account',
      state: input.state,
      nonce: input.nonce,
      code_challenge: input.challenge,
      code_challenge_method: 'S256',
    });
    return `${AUTHORIZE_URL}?${query}`;
  }

  async identify(input: {
    code: string;
    verifier: string;
    nonce: string;
    redirectUri: string;
  }): Promise<GoogleIdentity> {
    const claims = this.claims(await this.exchange(input));
    const id = this.env.GOOGLE_CLIENT_ID;
    if (claims.aud !== id || (claims.azp !== undefined && claims.azp !== id)) {
      throw new GoogleError('wrong audience');
    }
    if (claims.exp * 1000 <= Date.now()) throw new GoogleError('expired');
    if (!safeEqual(claims.nonce, input.nonce)) throw new GoogleError('wrong nonce');
    const domain = claims.email.slice(claims.email.lastIndexOf('@') + 1);
    return {
      sub: claims.sub,
      email: claims.email,
      trusted:
        domain === 'gmail.com' ||
        domain === 'googlemail.com' ||
        claims.hd?.toLowerCase() === domain,
    };
  }

  private async exchange(input: {
    code: string;
    verifier: string;
    redirectUri: string;
  }): Promise<string> {
    let body: unknown;
    try {
      const res = await fetch(TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: input.code,
          code_verifier: input.verifier,
          redirect_uri: input.redirectUri,
          client_id: this.env.GOOGLE_CLIENT_ID,
          client_secret: this.env.GOOGLE_CLIENT_SECRET,
        }).toString(),
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new GoogleError(`token endpoint answered ${res.status}`);
      body = await res.json();
    } catch (err) {
      if (err instanceof GoogleError) throw err;
      throw new GoogleError('token endpoint unreachable or unreadable');
    }
    const parsed = TokenAnswer.safeParse(body);
    if (!parsed.success) throw new GoogleError('no id token');
    return parsed.data.id_token;
  }

  /**
   * The signature is not checked: the token comes straight from Google's token endpoint over
   * TLS, which proves the issuer (OpenID Connect Core 3.1.3.7, point 6).
   */
  private claims(idToken: string): z.infer<typeof Claims> {
    let payload: unknown;
    try {
      payload = JSON.parse(Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString('utf8'));
    } catch {
      throw new GoogleError('unreadable id token');
    }
    const parsed = Claims.safeParse(payload);
    if (!parsed.success) {
      // Only the names of the claims, never their values.
      throw new GoogleError(`bad claims: ${parsed.error.issues.map((i) => i.path[0]).join(',')}`);
    }
    return parsed.data;
  }
}
