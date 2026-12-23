import { Inject, Injectable } from '@nestjs/common';
import { ENV, type Env } from '../../config/env.js';
import {
  OutsideCallService,
  OutsideUnavailable,
  type OutsideAnswer,
  type OutsideRequest,
} from '../../integrations/outside-call.service.js';
import type { Problem } from '../zatca/client.js';

export const ETA_ENVIRONMENTS = ['preprod'] as const;
export type EtaEnvironment = (typeof ETA_ENVIRONMENTS)[number];

const HOSTS: Record<EtaEnvironment, { identity: string; api: string }> = {
  preprod: {
    identity: 'https://id.preprod.eta.gov.eg',
    api: 'https://api.preprod.invoicing.eta.gov.eg/api/v1.0',
  },
};

export interface EtaAccount {
  tenantId: string;
  environment: EtaEnvironment;
  clientId: string;
  clientSecret: string;
}
export interface EtaReceipt {
  uuid: string;
  longId: string | null;
  submissionId: string;
}
export type EtaSent =
  | ({ status: 'submitted' } & EtaReceipt)
  | { status: 'invalid'; problems: Problem[] }
  /** Refused for a reason that is not in the document. */
  | { status: 'refused'; problems: Problem[] };
export type EtaVerdict =
  { status: 'valid' } | { status: 'invalid'; problems: Problem[] } | { status: 'checking' };

/** ETA did not accept the company's credentials. */
export class EtaCredentialsRefused extends Error {}

const text = (v: unknown, max = 100) => (typeof v === 'string' && v ? v.slice(0, max) : null);
const record = (v: unknown) =>
  (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
const records = (v: unknown) => (Array.isArray(v) ? v.map(record) : []);

const MAX_PROBLEMS = 20;

/** Their error tree, flattened to the leaves: the outer ones only say "validation error". */
export function etaProblems(error: unknown): Problem[] {
  const walk = (e: Record<string, unknown>, depth: number): Problem[] => {
    const inner = [...records(e.details), ...records(e.innerError)];
    if (inner.length && depth < 5) return inner.flatMap((i) => walk(i, depth + 1));
    const code = text(e.code) ?? text(e.errorCode);
    const message = text(e.message, 1000) ?? text(e.error, 1000);
    const at = text(e.target) ?? text(e.propertyPath);
    if (!code && !message) return [];
    return [
      {
        code: code ?? 'ETA',
        message: [message, at].filter(Boolean).join(' - ') || undefined,
      },
    ];
  };
  return walk(record(error), 0).slice(0, MAX_PROBLEMS);
}
const orStatus = (problems: Problem[], a: OutsideAnswer): Problem[] =>
  problems.length ? problems : [{ code: `HTTP_${a.status}` }];

/** The Egyptian e-invoicing API. Nothing leaves for an environment the server has not opened. */
@Injectable()
export class EtaClient {
  /** A token lasts an hour, and ETA asks not to request one for every call. */
  private readonly tokens = new Map<string, { clientId: string; token: string; until: number }>();

  constructor(
    private readonly calls: OutsideCallService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Signs in afresh, to check credentials before they are kept. */
  async signIn(a: EtaAccount): Promise<string> {
    const answer = await this.call(a, {
      operation: 'sign_in',
      url: `${HOSTS[a.environment].identity}/connect/token`,
      headers: {},
      form: {
        grant_type: 'client_credentials',
        client_id: a.clientId,
        client_secret: a.clientSecret,
        scope: 'InvoicingAPI',
      },
    });
    if (answer.status === 400 || answer.status === 401) throw new EtaCredentialsRefused();
    const token = answer.json.access_token;
    if (answer.status !== 200 || typeof token !== 'string') throw unexpected(answer);
    const seconds = Number(answer.json.expires_in) || 0;
    this.tokens.set(a.tenantId, {
      clientId: a.clientId,
      token,
      until: Date.now() + (seconds - 60) * 1000,
    });
    return token;
  }

  /** Sends one document. `body` is its JSON text. */
  async submit(a: EtaAccount, body: string, number: string): Promise<EtaSent> {
    const answer = await this.authorized(a, {
      operation: 'submit',
      reference: number,
      url: `${HOSTS[a.environment].api}/documentsubmissions`,
      headers: {},
      body: { documents: [JSON.parse(body) as unknown] },
    });
    const error = record(answer.json.error ?? answer.json);
    if (answer.status === 400) {
      return { status: 'invalid', problems: orStatus(etaProblems(error), answer) };
    }
    if (answer.status === 403) {
      return { status: 'refused', problems: orStatus(etaProblems(error), answer) };
    }
    // 422: the same document came less than ten minutes ago. By the next try it can be found.
    if (answer.status !== 202 && answer.status !== 200) throw unexpected(answer);
    const refused = records(answer.json.rejectedDocuments)[0];
    if (refused) {
      return { status: 'invalid', problems: orStatus(etaProblems(refused.error), answer) };
    }
    const accepted = records(answer.json.acceptedDocuments)[0];
    const uuid = text(accepted?.uuid);
    const submissionId = text(answer.json.submissionUUID) ?? text(answer.json.submissionId);
    if (!uuid || !submissionId) throw unexpected(answer);
    return { status: 'submitted', uuid, submissionId, longId: text(accepted?.longId) };
  }

  /** Looks for a document whose receipt was lost. Null: ETA does not have it. */
  async find(a: EtaAccount, number: string, issuedAt: string): Promise<EtaReceipt | null> {
    const around = (ms: number) =>
      new Date(new Date(issuedAt).getTime() + ms).toISOString().slice(0, 19);
    const query = new URLSearchParams({
      internalID: number,
      direction: 'Sent',
      issueDateFrom: around(-3_600_000),
      issueDateTo: around(3_600_000),
    });
    const answer = await this.read(a, 'find', number, `/documents/search?${query}`);
    if (answer.status !== 200 || !Array.isArray(answer.json.result)) throw unexpected(answer);
    const found = records(answer.json.result).find(
      (d) =>
        (d.internalId ?? d.internalID) === number &&
        ['submitted', 'valid'].includes(String(d.status).toLowerCase()),
    );
    const uuid = text(found?.uuid);
    const submissionId = text(found?.submissionUUID);
    return uuid && submissionId ? { uuid, submissionId, longId: text(found?.longId) } : null;
  }

  async verdict(a: EtaAccount, r: EtaReceipt, number: string): Promise<EtaVerdict> {
    const id = encodeURIComponent;
    const answer = await this.read(
      a,
      'result',
      number,
      `/documentsubmissions/${id(r.submissionId)}`,
    );
    if (answer.status === 404) return { status: 'checking' };
    if (answer.status !== 200) throw unexpected(answer);
    const mine = records(answer.json.documentSummary).find((d) => d.uuid === r.uuid);
    switch (String(mine?.status).toLowerCase()) {
      case 'valid':
      case 'cancelled': // This and the next only happen to a document that was valid first.
      case 'rejected':
        return { status: 'valid' };
      case 'invalid':
        break;
      default:
        return { status: 'checking' };
    }
    const details = await this.read(a, 'reasons', number, `/documents/${id(r.uuid)}/details`);
    if (details.status !== 200) throw unexpected(details);
    const steps = records(record(details.json.validationResults).validationSteps);
    const problems = steps
      .flatMap((s) =>
        Array.isArray(s.error) ? s.error.flatMap(etaProblems) : etaProblems(s.error),
      )
      .slice(0, MAX_PROBLEMS);
    return { status: 'invalid', problems: problems.length ? problems : [{ code: 'ETA_INVALID' }] };
  }

  private read(a: EtaAccount, operation: string, reference: string, path: string) {
    return this.authorized(a, {
      operation,
      reference,
      url: `${HOSTS[a.environment].api}${path}`,
      method: 'GET',
      headers: {},
    });
  }

  private async authorized(
    a: EtaAccount,
    r: Omit<OutsideRequest, 'tenantId' | 'provider'>,
  ): Promise<OutsideAnswer> {
    const kept = this.tokens.get(a.tenantId);
    const token =
      kept && kept.clientId === a.clientId && kept.until > Date.now()
        ? kept.token
        : await this.signIn(a);
    const answer = await this.call(a, { ...r, headers: { Authorization: `Bearer ${token}` } });
    if (answer.status === 401) {
      this.tokens.delete(a.tenantId);
      throw unexpected(answer);
    }
    return answer;
  }

  private call(
    a: EtaAccount,
    r: Omit<OutsideRequest, 'tenantId' | 'provider'>,
  ): Promise<OutsideAnswer> {
    if (!this.env.ETA_ENVIRONMENTS.includes(a.environment)) {
      throw new OutsideUnavailable(`eta: ${a.environment} is not open on this server`);
    }
    return this.calls.call({ ...r, tenantId: a.tenantId, provider: 'eta' });
  }
}

const unexpected = (a: OutsideAnswer) =>
  new OutsideUnavailable(`eta: unexpected answer (${a.status})`);
