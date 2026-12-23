import { Inject, Injectable } from '@nestjs/common';
import { ENV, type Env } from '../../config/env.js';
import {
  OutsideCallService,
  OutsideUnavailable,
  type OutsideAnswer,
} from '../../integrations/outside-call.service.js';
import type { ZatcaEnvironment } from './unit.js';

const BASE = 'https://gw-fatoora.zatca.gov.sa/e-invoicing';
const PATH: Record<ZatcaEnvironment, string> = {
  sandbox: 'developer-portal',
  simulation: 'simulation',
  production: 'core',
};

export interface Credentials {
  token: string;
  secret: string;
}
export interface Problem {
  code: string;
  message?: string;
}
export interface Submission {
  uuid: string;
  hash: string;
  xml: string;
  /** Our number, for the call log only. */
  number: string;
}
/** Who is calling, and which of ZATCA's environments. */
export interface Target {
  tenantId: string;
  environment: ZatcaEnvironment;
}
export type ZatcaAnswer =
  | { status: 'cleared'; xml: string; warnings: Problem[] }
  | { status: 'reported'; warnings: Problem[] }
  | { status: 'rejected'; problems: Problem[] };

/** ZATCA said no to a request that is not about one document (one-time password, credentials). */
export class ZatcaRefused extends Error {
  constructor(readonly problems: Problem[]) {
    super(`ZATCA refused: ${problems.map((p) => p.code).join(', ')}`);
  }
}

/** ZATCA's "Fatoora" API, version 2. Nothing leaves for an environment the server has not opened. */
@Injectable()
export class ZatcaClient {
  constructor(
    private readonly calls: OutsideCallService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Swap a one-time password from the Fatoora portal for a certificate good for checks only. */
  async complianceCertificate(t: Target, csr: string, otp: string) {
    const a = await this.post(t, 'compliance_certificate', '/compliance', { csr }, { OTP: otp });
    const { credentials, requestId } = this.certificate(a);
    if (!requestId) throw new OutsideUnavailable('zatca: no request id');
    return { credentials, requestId };
  }

  async productionCertificate(t: Target, c: Credentials, requestId: string): Promise<Credentials> {
    const a = await this.post(
      t,
      'production_certificate',
      '/production/csids',
      { compliance_request_id: requestId },
      basic(c),
    );
    return this.certificate(a).credentials;
  }

  /** One of the sample documents ZATCA wants to see before it gives the real certificate. */
  async check(t: Target, c: Credentials, s: Submission): Promise<void> {
    const a = await this.post(t, 'compliance_check', '/compliance/invoices', body(s), basic(c), s);
    const problems = messages(a.json, 'errorMessages');
    if (a.status > 299 || problems.length) {
      throw new ZatcaRefused(problems.length ? problems : [{ code: `HTTP_${a.status}` }]);
    }
  }

  /** Sends a signed document: a simplified one is reported, a standard one is cleared. */
  async submit(t: Target, c: Credentials, s: Submission, simplified: boolean) {
    return simplified ? this.report(t, c, s) : this.clear(t, c, s);
  }

  private async report(t: Target, c: Credentials, s: Submission): Promise<ZatcaAnswer> {
    const a = await this.post(
      t,
      'report',
      '/invoices/reporting/single',
      body(s),
      { ...basic(c), 'Clearance-Status': '0' },
      s,
      [409],
    );
    // Already there: an earlier answer was lost on its way back.
    if (a.status === 409 || a.status === 208) return { status: 'reported', warnings: [] };
    const refused = refusal(a);
    if (refused) return refused;
    if (a.json.reportingStatus !== 'REPORTED') throw unexpected(a);
    return { status: 'reported', warnings: messages(a.json, 'warningMessages') };
  }

  private async clear(t: Target, c: Credentials, s: Submission): Promise<ZatcaAnswer> {
    const a = await this.post(
      t,
      'clear',
      '/invoices/clearance/single',
      body(s),
      { ...basic(c), 'Clearance-Status': '1' },
      s,
      [303],
    );
    // ZATCA has switched clearance off for now: standard documents are reported instead.
    if (a.status === 303) return this.report(t, c, s);
    const refused = refusal(a);
    if (refused) return refused;
    if (typeof a.json.clearedInvoice !== 'string') throw unexpected(a);
    return {
      status: 'cleared',
      xml: Buffer.from(a.json.clearedInvoice, 'base64').toString('utf8'),
      warnings: messages(a.json, 'warningMessages'),
    };
  }

  private certificate(a: OutsideAnswer): { credentials: Credentials; requestId: string } {
    const { binarySecurityToken: token, secret, requestID } = a.json;
    if (a.status !== 200) {
      const problems = [...messages(a.json, 'errorMessages'), ...plainErrors(a.json)];
      throw new ZatcaRefused(problems.length ? problems : [{ code: `HTTP_${a.status}` }]);
    }
    if (typeof token !== 'string' || typeof secret !== 'string') throw unexpected(a);
    const known = typeof requestID === 'number' || typeof requestID === 'string';
    return { credentials: { token, secret }, requestId: known ? String(requestID) : '' };
  }

  private post(
    t: Target,
    operation: string,
    path: string,
    payload: object,
    headers: Record<string, string>,
    s?: Submission,
    alsoOk?: number[],
  ): Promise<OutsideAnswer> {
    if (!this.env.ZATCA_ENVIRONMENTS.includes(t.environment)) {
      throw new OutsideUnavailable(`zatca: ${t.environment} is not open on this server`);
    }
    return this.calls.call({
      tenantId: t.tenantId,
      provider: 'zatca',
      operation,
      reference: s?.number,
      url: `${BASE}/${PATH[t.environment]}${path}`,
      headers: { 'Accept-Version': 'V2', 'Accept-Language': 'ar', ...headers },
      body: payload,
      alsoOk,
    });
  }
}

const basic = (c: Credentials) => ({
  Authorization: `Basic ${Buffer.from(`${c.token}:${c.secret}`).toString('base64')}`,
});
const body = (s: Submission) => ({
  invoiceHash: s.hash,
  uuid: s.uuid,
  invoice: Buffer.from(s.xml, 'utf8').toString('base64'),
});
const unexpected = (a: OutsideAnswer) =>
  new OutsideUnavailable(`zatca: unexpected answer (${a.status})`);

/** Only 400 is a verdict on the document. Anything else (credentials, path) is tried again. */
function refusal(a: OutsideAnswer): ZatcaAnswer | null {
  if (a.status !== 400 && a.status < 300) {
    const no =
      a.json.clearanceStatus === 'NOT_CLEARED' || a.json.reportingStatus === 'NOT_REPORTED';
    return no ? { status: 'rejected', problems: verdict(a) } : null;
  }
  if (a.status === 400) return { status: 'rejected', problems: verdict(a) };
  throw unexpected(a);
}

function verdict(a: OutsideAnswer): Problem[] {
  const found = messages(a.json, 'errorMessages');
  return found.length ? found : [...plainErrors(a.json), { code: `HTTP_${a.status}` }].slice(0, 1);
}

const MAX_MESSAGES = 20;
const short = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);

function list(value: unknown): Problem[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_MESSAGES).map((m: unknown) => {
    const { code, message } = (m && typeof m === 'object' ? m : {}) as Record<string, unknown>;
    return { code: short(code, 100) ?? 'ZATCA', message: short(message ?? m, 1000) };
  });
}
function messages(json: Record<string, unknown>, kind: 'errorMessages' | 'warningMessages') {
  const results = json.validationResults;
  return results && typeof results === 'object'
    ? list((results as Record<string, unknown>)[kind])
    : [];
}
/** Errors about the request itself come as { errors: [...] } or { code, message }. */
function plainErrors(json: Record<string, unknown>): Problem[] {
  if (Array.isArray(json.errors)) return list(json.errors);
  return typeof json.code === 'string' ? list([json]) : [];
}
