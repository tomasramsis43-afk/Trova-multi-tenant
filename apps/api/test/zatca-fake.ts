import { createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import {
  bits,
  children,
  oid,
  printable,
  sequence,
  setOf,
  tlv,
  utf8,
} from '../src/e-invoicing/zatca/der.js';

const authority = generateKeyPairSync('ec', { namedCurve: 'secp256k1' }).privateKey;
const time = (d: Date) =>
  tlv(0x17, Buffer.from(`${d.toISOString().slice(2, 19).replace(/[-:T]/g, '')}Z`, 'ascii'));
const nameOf = (cn: string) =>
  sequence(
    setOf(sequence(oid('2.5.4.6'), printable('SA'))),
    setOf(sequence(oid('2.5.4.3'), utf8(cn))),
  );

/** A certificate from a made-up authority, for tests only. */
export function issueCertificate(
  spki: Buffer,
  validUntil = new Date(Date.now() + 5 * 365 * 86_400_000),
): string {
  const algorithm = sequence(oid('1.2.840.10045.4.3.2'));
  const tbs = sequence(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))),
    tlv(0x02, Buffer.from([0x5a, 1, 2, 3, 4, 5, 6, 7, 8, 9])),
    algorithm,
    nameOf('TEST-AUTHORITY & CO'),
    sequence(time(new Date('2026-01-01T00:00:00Z')), time(validUntil)),
    nameOf('TEST-UNIT'),
    spki,
  );
  return sequence(tbs, algorithm, bits(sign('sha256', tbs, authority))).toString('base64');
}

/** The public key inside a certificate request, as ZATCA sends it back in a certificate. */
export function requestKey(csr: string): Buffer {
  const der = Buffer.from(
    Buffer.from(csr, 'base64')
      .toString('utf8')
      .replace(/-----[^-]+-----|\s/g, ''),
    'base64',
  );
  const info = children(der)[0]!;
  const key = children(sequence(info))[2]!;
  return createPublicKey({ key: sequence(key), format: 'der', type: 'spki' }).export({
    type: 'spki',
    format: 'der',
  });
}

interface Reply {
  status: number;
  json: object;
}

/** Stands in for ZATCA. It accepts what is well signed, unless told what to answer next. */
export class FakeZatca {
  requests: { path: string; headers: Record<string, string> }[] = [];
  documents: { uuid: string; hash: string; xml: string }[] = [];
  /** Answers with a certificate for a key that is not the caller's. */
  wrongKey = false;
  private key: Buffer | null = null;
  private replies: { path: string; reply: Reply | 'down' }[] = [];

  reset(): void {
    this.requests = [];
    this.documents = [];
    this.replies = [];
    this.wrongKey = false;
  }

  /** What the next call whose address ends this way gets. */
  next(path: string, reply: Reply | 'down'): void {
    this.replies.push({ path, reply });
  }

  async fetch(input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> {
    const url = new URL(String(input));
    if (url.origin !== 'https://gw-fatoora.zatca.gov.sa') throw new Error(`Unexpected ${url}`);
    const path = url.pathname.replace('/e-invoicing', '');
    const headers = init!.headers as Record<string, string>;
    this.requests.push({ path, headers });
    const sent = JSON.parse(String(init!.body)) as Record<string, string>;
    if (sent.invoice) {
      const xml = Buffer.from(sent.invoice, 'base64').toString('utf8');
      this.documents.push({ uuid: sent.uuid!, hash: sent.invoiceHash!, xml });
    }
    const at = this.replies.findIndex((r) => path.endsWith(r.path));
    const { reply } = at < 0 ? { reply: null } : this.replies.splice(at, 1)[0]!;
    if (reply === 'down') throw new TypeError('fetch failed');
    const { status, json } = reply ?? this.answer(path, sent, headers);
    return new Response(JSON.stringify(json), { status });
  }

  private answer(path: string, sent: Record<string, string>, headers: Record<string, string>) {
    const basic = headers.Authorization?.startsWith('Basic ');
    if (path.endsWith('/compliance')) {
      if (headers.OTP !== '123456') return { status: 400, json: { code: 'Invalid-OTP' } };
      this.key = requestKey(sent.csr!);
      return this.certificate(this.wrongKey);
    }
    if (!basic) return { status: 401, json: {} };
    if (path.endsWith('/production/csids')) return this.certificate(false);
    const { xml, hash, uuid } = this.documents.at(-1)!;
    const signed = /<ds:SignatureValue>([^<]+)</.exec(xml)![1]!;
    const good = verify(
      'sha256',
      Buffer.from(hash, 'base64'),
      createPublicKey({ key: this.key!, format: 'der', type: 'spki' }),
      Buffer.from(signed, 'base64'),
    );
    if (!good || !xml.includes(`<cbc:UUID>${uuid}</cbc:UUID>`)) return { status: 400, json: {} };
    const validationResults = { status: 'PASS', errorMessages: [], warningMessages: [] };
    if (path.endsWith('/compliance/invoices')) return { status: 200, json: { validationResults } };
    if (path.endsWith('/reporting/single')) {
      return { status: 200, json: { validationResults, reportingStatus: 'REPORTED' } };
    }
    const cleared = xml
      .replace(/(<cbc:ID>QR<.*?mimeCode="text\/plain">)[^<]+/s, '$1Q0xFQVJFRA==')
      .replace('</Invoice>', '<!-- CLEARED BY ZATCA --></Invoice>');
    return {
      status: 200,
      json: {
        validationResults,
        clearanceStatus: 'CLEARED',
        clearedInvoice: Buffer.from(cleared).toString('base64'),
      },
    };
  }

  private certificate(wrong: boolean): Reply {
    const other = generateKeyPairSync('ec', { namedCurve: 'secp256k1' }).publicKey;
    const key = wrong ? other.export({ type: 'spki', format: 'der' }) : this.key!;
    return {
      status: 200,
      json: {
        requestID: 1234,
        binarySecurityToken: Buffer.from(issueCertificate(key)).toString('base64'),
        secret: 'fake-secret',
      },
    };
  }
}
