import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  X509Certificate,
} from 'node:crypto';
import { bits, children, octets, oid, printable, sequence, setOf, tlv, utf8 } from './der.js';

export const ZATCA_ENVIRONMENTS = ['sandbox', 'simulation', 'production'] as const;
export type ZatcaEnvironment = (typeof ZATCA_ENVIRONMENTS)[number];

/** Tells ZATCA's certificate authority which environment the certificate is for. */
const TEMPLATE: Record<ZatcaEnvironment, string> = {
  sandbox: 'TSTZATCA-Code-Signing',
  simulation: 'PREZATCA-Code-Signing',
  production: 'ZATCA-Code-Signing',
};

export function newPrivateKey(): string {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'secp256k1' });
  return privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
}

export const publicKeyOf = (privateKeyPem: string): Buffer =>
  createPublicKey(privateKeyPem).export({ type: 'spki', format: 'der' });

export interface UnitDetails {
  environment: ZatcaEnvironment;
  commonName: string;
  /** 1-<solution>|2-<version>|3-<serial> */
  serial: string;
  vatNumber: string;
  organization: string;
  organizationUnit: string;
  location: string;
  industry: string;
}

function rdn(pairs: [string, Buffer][]): Buffer {
  return sequence(...pairs.map(([type, value]) => setOf(sequence(oid(type), value))));
}

/** The certificate request, as ZATCA takes it: base64 of the PEM text. */
export function certificateRequest(d: UnitDetails, privateKeyPem: string): string {
  const key = createPrivateKey(privateKeyPem);
  const subject = rdn([
    ['2.5.4.6', printable('SA')],
    ['2.5.4.11', utf8(d.organizationUnit)],
    ['2.5.4.10', utf8(d.organization)],
    ['2.5.4.3', utf8(d.commonName)],
  ]);
  const unit = rdn([
    ['2.5.4.4', utf8(d.serial)],
    ['0.9.2342.19200300.100.1.1', utf8(d.vatNumber)],
    // Issues standard and simplified documents.
    ['2.5.4.12', utf8('1100')],
    ['2.5.4.26', utf8(d.location)],
    ['2.5.4.15', utf8(d.industry)],
  ]);
  const extensions = sequence(
    sequence(oid('1.3.6.1.4.1.311.20.2'), octets(printable(TEMPLATE[d.environment]))),
    sequence(oid('2.5.29.17'), octets(sequence(tlv(0xa4, unit)))),
  );
  const info = sequence(
    tlv(0x02, Buffer.from([0])),
    subject,
    publicKeyOf(privateKeyPem),
    tlv(0xa0, sequence(oid('1.2.840.113549.1.9.14'), setOf(extensions))),
  );
  const der = sequence(info, sequence(oid('1.2.840.10045.4.3.2')), bits(sign('sha256', info, key)));
  const body = der
    .toString('base64')
    .match(/.{1,64}/g)!
    .join('\n');
  const pem = `-----BEGIN CERTIFICATE REQUEST-----\n${body}\n-----END CERTIFICATE REQUEST-----\n`;
  return Buffer.from(pem, 'utf8').toString('base64');
}

export interface Certificate {
  /** DER in base64, on one line. */
  base64: string;
  /** base64 of the hex SHA-256 of `base64`: ZATCA's own way of writing it. */
  digest: string;
  issuer: string;
  serialNumber: string;
  publicKey: Buffer;
  /** The authority's signature on the certificate. */
  signature: Buffer;
  expiresAt: Date;
}

export const hexDigest = (text: string) =>
  Buffer.from(createHash('sha256').update(text, 'utf8').digest('hex')).toString('base64');

export function readCertificate(base64: string): Certificate {
  const der = Buffer.from(base64, 'base64');
  const x509 = new X509Certificate(der);
  const signature = children(der)[2];
  if (!signature) throw new Error('Certificate without a signature');
  return {
    base64,
    digest: hexDigest(base64),
    issuer: x509.issuer.split('\n').reverse().join(', '),
    serialNumber: BigInt(`0x${x509.serialNumber}`).toString(10),
    publicKey: x509.publicKey.export({ type: 'spki', format: 'der' }),
    // The first byte counts unused bits, always zero here.
    signature: signature.subarray(1),
    expiresAt: new Date(x509.validTo),
  };
}

/** The API user name ZATCA gives is the certificate itself, in base64 once more. */
export function certificateFromToken(token: string): string {
  return Buffer.from(token, 'base64').toString('utf8').replace(/\s+/g, '');
}
