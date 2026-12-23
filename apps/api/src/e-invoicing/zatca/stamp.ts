import { createHash, createPrivateKey, sign } from 'node:crypto';
import { buildXml, QR_SLOT, STAMP_SLOT, totals, type TaxDocument } from './ubl.js';
import { hexDigest, type Certificate } from './unit.js';

const DS = 'http://www.w3.org/2000/09/xmldsig#';
const XADES = 'http://uri.etsi.org/01903/v1.3.2#';
const SHA256 = 'http://www.w3.org/2001/04/xmlenc#sha256';
const C14N = 'http://www.w3.org/2006/12/xml-c14n11';
const XPATH = 'http://www.w3.org/TR/1999/REC-xpath-19991116';

/** SHA-256 of the canonical document without the stamp, the QR code and cac:Signature. */
export function invoiceHash(unsigned: string): string {
  const canonical = unsigned
    .slice(unsigned.indexOf('<Invoice'))
    .trimEnd()
    .replace(STAMP_SLOT, '')
    .replace(QR_SLOT, '')
    .replace(/<cac:Signature>.*?<\/cac:Signature>/s, '');
  return createHash('sha256').update(canonical, 'utf8').digest('base64');
}

/**
 * ZATCA hashes this element as text, on its own, so its spaces and its self-closed tag matter:
 * `forDigest` is the same text with the namespaces it inherits written out.
 */
function signedProperties(cert: Certificate, signedAt: string, forDigest: boolean): string {
  const ds = forDigest ? ` xmlns:ds="${DS}"` : '';
  const pad = ' '.repeat(32);
  return [
    `<xades:SignedProperties${forDigest ? ` xmlns:xades="${XADES}"` : ''} Id="xadesSignedProperties">`,
    `    <xades:SignedSignatureProperties>`,
    `        <xades:SigningTime>${signedAt}</xades:SigningTime>`,
    `        <xades:SigningCertificate>`,
    `            <xades:Cert>`,
    `                <xades:CertDigest>`,
    `                    <ds:DigestMethod${ds} Algorithm="${SHA256}"/>`,
    `                    <ds:DigestValue${ds}>${cert.digest}</ds:DigestValue>`,
    `                </xades:CertDigest>`,
    `                <xades:IssuerSerial>`,
    `                    <ds:X509IssuerName${ds}>${escape(cert.issuer)}</ds:X509IssuerName>`,
    `                    <ds:X509SerialNumber${ds}>${cert.serialNumber}</ds:X509SerialNumber>`,
    `                </xades:IssuerSerial>`,
    `            </xades:Cert>`,
    `        </xades:SigningCertificate>`,
    `    </xades:SignedSignatureProperties>`,
    `</xades:SignedProperties>`,
  ].join(`\n${pad}`);
}

const escape = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function stampXml(hash: string, signature: string, cert: Certificate, signedAt: string): string {
  const without = (path: string) =>
    `<ds:Transform Algorithm="${XPATH}"><ds:XPath>not(//ancestor-or-self::${path})</ds:XPath></ds:Transform>`;
  return `<ext:UBLExtensions>
        <ext:UBLExtension>
            <ext:ExtensionURI>urn:oasis:names:specification:ubl:dsig:enveloped:xades</ext:ExtensionURI>
            <ext:ExtensionContent>
                <sig:UBLDocumentSignatures xmlns:sac="urn:oasis:names:specification:ubl:schema:xsd:SignatureAggregateComponents-2" xmlns:sbc="urn:oasis:names:specification:ubl:schema:xsd:SignatureBasicComponents-2" xmlns:sig="urn:oasis:names:specification:ubl:schema:xsd:CommonSignatureComponents-2">
                    <sac:SignatureInformation>
                        <cbc:ID>urn:oasis:names:specification:ubl:signature:1</cbc:ID>
                        <sbc:ReferencedSignatureID>urn:oasis:names:specification:ubl:signature:Invoice</sbc:ReferencedSignatureID>
                        <ds:Signature xmlns:ds="${DS}" Id="signature">
                            <ds:SignedInfo>
                                <ds:CanonicalizationMethod Algorithm="${C14N}"/>
                                <ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha256"/>
                                <ds:Reference Id="invoiceSignedData" URI="">
                                    <ds:Transforms>
                                        ${without('ext:UBLExtensions')}
                                        ${without('cac:Signature')}
                                        ${without("cac:AdditionalDocumentReference[cbc:ID='QR']")}
                                        <ds:Transform Algorithm="${C14N}"/>
                                    </ds:Transforms>
                                    <ds:DigestMethod Algorithm="${SHA256}"/>
                                    <ds:DigestValue>${hash}</ds:DigestValue>
                                </ds:Reference>
                                <ds:Reference Type="${DS}SignatureProperties" URI="#xadesSignedProperties">
                                    <ds:DigestMethod Algorithm="${SHA256}"/>
                                    <ds:DigestValue>${hexDigest(signedProperties(cert, signedAt, true))}</ds:DigestValue>
                                </ds:Reference>
                            </ds:SignedInfo>
                            <ds:SignatureValue>${signature}</ds:SignatureValue>
                            <ds:KeyInfo>
                                <ds:X509Data>
                                    <ds:X509Certificate>${cert.base64}</ds:X509Certificate>
                                </ds:X509Data>
                            </ds:KeyInfo>
                            <ds:Object>
                                <xades:QualifyingProperties xmlns:xades="${XADES}" Target="signature">
                                ${signedProperties(cert, signedAt, false)}
                                </xades:QualifyingProperties>
                            </ds:Object>
                        </ds:Signature>
                    </sac:SignatureInformation>
                </sig:UBLDocumentSignatures>
            </ext:ExtensionContent>
        </ext:UBLExtension>
    </ext:UBLExtensions>`;
}

/** Tag, length, value. A length is one byte, so a long seller name is cut between characters. */
function qrField(tag: number, value: string | Buffer): Buffer {
  let bytes = Buffer.from(value as string);
  if (bytes.length > 255) {
    let end = 255;
    while ((bytes[end]! & 0xc0) === 0x80) end--;
    bytes = bytes.subarray(0, end);
  }
  return Buffer.concat([Buffer.from([tag, bytes.length]), bytes]);
}

export interface Stamped {
  xml: string;
  hash: string;
  qr: string;
}

/** Builds, hashes and signs a document. Nothing here talks to ZATCA. */
export function stamp(
  doc: TaxDocument,
  keys: { privateKeyPem: string; certificate: Certificate },
  now: Date,
): Stamped {
  const unsigned = buildXml(doc);
  const hash = invoiceHash(unsigned);
  // The signature is made over the raw hash, and hashes it once more on the way.
  const signature = sign(
    'sha256',
    Buffer.from(hash, 'base64'),
    createPrivateKey(keys.privateKeyPem),
  ).toString('base64');
  const { total, tax } = totals(doc.lines);
  const fields: (string | Buffer)[] = [
    doc.seller.name,
    doc.seller.vatNumber ?? '',
    `${doc.date}T${doc.time}`,
    total,
    tax,
    hash,
    signature,
    keys.certificate.publicKey,
  ];
  if (doc.simplified) fields.push(keys.certificate.signature);
  const qr = Buffer.concat(fields.map((v, i) => qrField(i + 1, v))).toString('base64');
  const signedAt = `${now.toISOString().slice(0, 19)}Z`;
  const reference = `<cac:AdditionalDocumentReference>
        <cbc:ID>QR</cbc:ID>
        <cac:Attachment>
            <cbc:EmbeddedDocumentBinaryObject mimeCode="text/plain">${qr}</cbc:EmbeddedDocumentBinaryObject>
        </cac:Attachment>
    </cac:AdditionalDocumentReference>`;
  // Functions, so a "$" in the text is never read as a replacement pattern.
  const xml = unsigned
    .replace(STAMP_SLOT, () => stampXml(hash, signature, keys.certificate, signedAt))
    .replace(QR_SLOT, () => reference);
  return { xml, hash, qr };
}

/** The QR code inside a document, such as the one ZATCA hands back after clearance. */
export function qrOf(xml: string): string | null {
  const m =
    /<cbc:ID>QR<\/cbc:ID>\s*<cac:Attachment>\s*<cbc:EmbeddedDocumentBinaryObject[^>]*>([^<]+)</.exec(
      xml,
    );
  return m?.[1]?.trim() ?? null;
}
