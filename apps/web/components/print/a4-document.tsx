'use client';

import { add, currencyDecimals, isZero } from '@trova/money';
import QRCode from 'qrcode';
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { api } from '../../lib/api';
import { formatAmount, formatDate } from '../../lib/format';
import { useSession } from '../../lib/session';
import { qtyText, useMoney } from '../sales/common';
import { accentFromLogo, NEUTRAL_ACCENT } from './accent';
import { PrintPortal } from './print-portal';

interface Address {
  street?: string | null;
  buildingNo?: string | null;
  district?: string | null;
  city?: string | null;
  postalCode?: string | null;
}

interface Seller extends Address {
  legalName: string;
  tradeName: string | null;
  vatNumber: string | null;
  crNumber: string | null;
  logo?: string | null;
}

/** One line, building first. Empty when the parts are not filled in. */
export const addressLine = (s: Address) =>
  [
    [s.buildingNo, s.street].filter(Boolean).join(' '),
    s.district,
    [s.city, s.postalCode].filter(Boolean).join(' '),
  ]
    .filter(Boolean)
    .join('، ');

/** The e-invoice code, drawn sharp enough to scan from paper. */
function useQr(text: string | null | undefined): string | null {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let stop = false;
    setSrc(null);
    if (text) {
      QRCode.toDataURL(text, { margin: 1, width: 600, errorCorrectionLevel: 'L' }).then(
        (v) => !stop && setSrc(v),
        () => undefined,
      );
    }
    return () => {
      stop = true;
    };
  }, [text]);
  return src;
}

/** Neutral until the logo has been read, so printing never waits for it. */
function useAccent(logo: string | null | undefined): string {
  const [accent, setAccent] = useState(NEUTRAL_ACCENT);
  useEffect(() => {
    let stop = false;
    setAccent(NEUTRAL_ACCENT);
    if (logo) void accentFromLogo(logo).then((v) => !stop && setAccent(v));
    return () => {
      stop = true;
    };
  }, [logo]);
  return accent;
}

/**
 * The seller's printed details. The second address is for a server that has not been
 * redeployed yet; it needs company.settings.view.
 */
export function useSeller(): Seller {
  const { access } = useSession();
  const [seller, setSeller] = useState<Seller | null>(null);
  useEffect(() => {
    setSeller(null);
    api<Seller>('/v1/sales/print-header')
      .catch(() => api<Seller>('/v1/company'))
      .then(setSeller, () => setSeller(null));
  }, [access.companyId]);
  return (
    seller ?? {
      legalName: access.company.legalName,
      tradeName: null,
      vatNumber: null,
      crNumber: null,
    }
  );
}

export interface A4Line {
  key: number;
  name: string;
  qty: string;
  /** Said in place of the quantity on a line that has none, such as a price reduction. */
  qtyLabel?: string;
  unitPrice: string | null;
  discount: string | null;
  /** As typed with the tax inside; printed under the figures before tax. */
  grossUnitPrice?: string | null;
  grossDiscount?: string | null;
  net: string;
  tax: string;
  taxRate: string | null;
  /** Sold by the pack: the unit of qty, and the same quantity in the base unit. */
  unit?: string;
  inBase?: string;
}

export interface A4DocumentProps {
  title: string;
  number: string | null;
  /** Said across the top when the paper is not a final document. */
  warning: string | null;
  /** The code of an accepted e-invoice. Without it the paper is not an e-invoice. */
  qr?: string | null;
  dates: [string, string | null | undefined][];
  customer: ({ nameAr: string; vatNumber: string | null; address: string | null } & Address) | null;
  lines: A4Line[];
  totals: { netTotal: string; taxTotal: string; total: string };
  notes: (string | null | undefined)[];
  /** Who the other side is; the buyer of a sale unless said otherwise. */
  partyLabel?: string;
  /** Of the amounts, when the document is in another currency than the company's. */
  currency?: string;
  /** Replaces the lines and totals, for a paper that is not a list of goods. */
  body?: ReactNode;
}

/** A document on A4. */
export function A4Document(doc: A4DocumentProps) {
  const seller = useSeller();
  const qr = useQr(doc.qr);
  const accent = useAccent(seller.logo);
  const base = useMoney();
  const currency = doc.currency ?? base.currency;
  const money = doc.currency
    ? (v: string) => formatAmount(v, currencyDecimals(doc.currency!))
    : base.money;
  const buyerAddress = doc.customer ? addressLine(doc.customer) || doc.customer.address : null;
  const discounts = doc.lines.some(
    (l) => (l.discount && !isZero(l.discount)) || (l.grossDiscount && !isZero(l.grossDiscount)),
  );
  const prices = doc.lines.some((l) => l.unitPrice !== null);
  const code = qr ? <img className="a4-qr" src={qr} alt="رمز الفاتورة الإلكترونية" /> : null;
  return (
    <PrintPortal page="size: A4; margin: 12mm;">
      <div className="a4" style={{ '--a4-accent': accent } as CSSProperties}>
        {doc.warning ? <div className="a4-warn">{doc.warning}</div> : null}
        <div className="a4-head">
          <div className="a4-seller">
            {seller.logo ? <img className="a4-logo" src={seller.logo} alt="" /> : null}
            <div>
              <h2>{seller.tradeName ?? seller.legalName}</h2>
              {seller.tradeName ? <div>{seller.legalName}</div> : null}
              {seller.vatNumber ? <div>الرقم الضريبي: {seller.vatNumber}</div> : null}
              {seller.crNumber ? <div>السجل التجاري: {seller.crNumber}</div> : null}
              {addressLine(seller) ? <div>{addressLine(seller)}</div> : null}
            </div>
          </div>
          <div className="a4-title">
            <h1>{doc.title}</h1>
            {doc.number ? (
              <div className="a4-number">
                رقم: <bdi>{doc.number}</bdi>
              </div>
            ) : null}
          </div>
        </div>
        <div className="a4-meta">
          <div className="a4-party">
            <div>
              <span className="a4-label">{doc.partyLabel ?? 'العميل'}: </span>
              <span className="a4-value">{doc.customer?.nameAr ?? '—'}</span>
            </div>
            {doc.customer?.vatNumber ? <div>الرقم الضريبي: {doc.customer.vatNumber}</div> : null}
            {buyerAddress ? <div>{buyerAddress}</div> : null}
          </div>
          {doc.dates.map(([label, value]) =>
            value ? (
              <div key={label}>
                <span className="a4-label">{label}: </span>
                <span className="a4-value">{formatDate(value)}</span>
              </div>
            ) : null,
          )}
          {doc.body ? code : null}
        </div>
        {doc.body ?? (
          <>
            <table className="a4-lines">
              <thead>
                <tr>
                  <th>#</th>
                  <th className="a4-item">الصنف</th>
                  <th className="n">الكمية</th>
                  {prices ? <th className="n">سعر الوحدة</th> : null}
                  {discounts ? <th className="n">خصم</th> : null}
                  <th className="n">الصافي</th>
                  <th className="n">الضريبة</th>
                  <th className="n">الإجمالي</th>
                </tr>
              </thead>
              <tbody>
                {doc.lines.map((l) => (
                  <tr key={l.key}>
                    <td>{l.key}</td>
                    <td className="a4-item">{l.name}</td>
                    <td className="n">
                      <span className="a4-qty">
                        {l.qtyLabel ?? qtyText(l.qty)}
                        {l.unit ? ` ${l.unit}` : ''}
                      </span>
                      {l.inBase ? <div className="a4-sub a4-base">{l.inBase}</div> : null}
                    </td>
                    {prices ? (
                      <td className="n">
                        {l.unitPrice ? money(l.unitPrice) : ''}
                        {l.grossUnitPrice != null ? (
                          <div className="a4-sub">شامل الضريبة {money(l.grossUnitPrice)}</div>
                        ) : null}
                      </td>
                    ) : null}
                    {discounts ? (
                      <td className="n">
                        {l.discount && !isZero(l.discount) ? money(l.discount) : ''}
                        {l.grossDiscount != null && !isZero(l.grossDiscount) ? (
                          <div className="a4-sub">شامل الضريبة {money(l.grossDiscount)}</div>
                        ) : null}
                      </td>
                    ) : null}
                    <td className="n">{money(l.net)}</td>
                    <td className="n a4-tax">
                      <span>{money(l.tax)}</span>
                      {l.taxRate !== null ? <span className="a4-sub"> ({l.taxRate}%)</span> : null}
                    </td>
                    <td className="n">{money(add(l.net, l.tax))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="a4-foot">
              <div className="a4-sum">
                <table className="a4-totals">
                  <tbody>
                    <tr>
                      <td>الإجمالي قبل الضريبة</td>
                      <td className="n">{money(doc.totals.netTotal)}</td>
                    </tr>
                    <tr>
                      <td>ضريبة القيمة المضافة</td>
                      <td className="n">{money(doc.totals.taxTotal)}</td>
                    </tr>
                  </tbody>
                </table>
                <div className="a4-grand">
                  {/* Drawn, not a background: it prints even where backgrounds are dropped. */}
                  <svg aria-hidden="true">
                    <rect width="100%" height="100%" rx="10" />
                  </svg>
                  <span>الإجمالي ({currency})</span>
                  <b>{money(doc.totals.total)}</b>
                </div>
              </div>
              {code}
            </div>
          </>
        )}
        {doc.notes.map((n, i) =>
          n ? (
            <div className="a4-memo" key={i}>
              {n}
            </div>
          ) : null,
        )}
      </div>
    </PrintPortal>
  );
}
