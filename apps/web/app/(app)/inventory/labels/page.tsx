'use client';

import { isZero } from '@trova/money';
import { useEffect, useState } from 'react';
import {
  ItemFinder,
  latin,
  useItems,
  useLoad,
  type Item,
} from '../../../../components/inventory/common';
import { PrintPortal } from '../../../../components/print/print-portal';
import { useMoney } from '../../../../components/sales/common';
import { Alert, Empty, SelectField } from '../../../../components/ui';
import { code128, QUIET_MODULES } from '../../../../lib/barcode';
import { priceSale } from '../../../../lib/pos/sale';
import { useSession } from '../../../../lib/session';
import { tr } from '../../../../lib/i18n';

/** Label stock. `bars` is the printed barcode height and `width` what it may span, in mm. */
const SIZES = {
  roll50: { name: 'رول حراري 50×25 مم', w: 50, h: 25, width: 46, bars: 8, perSheet: 0 },
  roll40: { name: 'رول حراري 40×25 مم', w: 40, h: 25, width: 36, bars: 8, perSheet: 0 },
  a4: { name: 'ورق A4 — 24 ملصقًا (70×37 مم)', w: 70, h: 37, width: 62, bars: 12, perSheet: 24 },
} as const;
type Size = keyof typeof SIZES;

/** Below this a module is too thin for common scanners and 203 dpi label printers. */
const MIN_MODULE_MM = 0.19;
const MAX_MODULE_MM = 0.5;
const MAX_LABELS = 2000;

interface TaxCode {
  id: string;
  rate: string;
}

interface Label {
  name: string;
  code: string;
  bars: string;
  price: string | null;
}

function Bars({ bars, size }: { bars: string; size: Size }) {
  const { width, bars: height } = SIZES[size];
  const modules = bars.length + 2 * QUIET_MODULES;
  // One rectangle per run of black modules.
  const runs = [...bars.matchAll(/1+/g)];
  return (
    <svg
      viewBox={`0 0 ${modules} 1`}
      preserveAspectRatio="none"
      shapeRendering="crispEdges"
      style={{ width: `${Math.min(width, modules * MAX_MODULE_MM)}mm`, height: `${height}mm` }}
      aria-hidden="true"
    >
      {runs.map((r) => (
        <rect key={r.index} x={r.index + QUIET_MODULES} width={r[0].length} height="1" />
      ))}
    </svg>
  );
}

function LabelView({ label, size }: { label: Label; size: Size }) {
  const { w, h, perSheet } = SIZES[size];
  return (
    <div
      className={perSheet ? 'lbl' : 'lbl lbl-roll'}
      style={{ width: `${w}mm`, height: `${h}mm` }}
    >
      <div className="lbl-name">{label.name}</div>
      <Bars bars={label.bars} size={size} />
      <div className="lbl-code">{label.code}</div>
      {label.price ? <div className="lbl-price">{label.price}</div> : null}
    </div>
  );
}

export default function LabelsPage() {
  const { access } = useSession();
  const { money, currency } = useMoney();
  const { search, error } = useItems();
  // Needs sales permission and module; without it labels carry no price.
  const taxes = useLoad<TaxCode[]>('/v1/sales/tax-codes');
  const [picked, setPicked] = useState<{ item: Item; copies: string }[]>([]);
  const [size, setSize] = useState<Size>('roll50');
  const [withPrice, setWithPrice] = useState(true);

  // Another company's items must not stay on the sheet.
  useEffect(() => setPicked([]), [access.companyId]);

  const rates = new Map((taxes.data ?? []).map((t) => [t.id, t.rate]));

  /** Price with tax, as the till charges it; null when it cannot be known. */
  function shelfPrice(i: Item): string | null {
    // Typed with the tax inside: it is the shelf price already.
    if (i.salePriceGross) return isZero(i.salePriceGross) ? null : i.salePriceGross;
    const rate = rates.get(i.saleTaxCodeId ?? '');
    if (!i.salePrice || rate === undefined || isZero(i.salePrice)) return null;
    const line = { itemId: i.id, qty: '1', unitPrice: i.salePrice, taxCodeId: '', taxRate: rate };
    return priceSale([line], access.company.baseCurrency).total;
  }

  const rows = picked.map((p) => {
    const code = p.item.barcode ?? p.item.sku;
    const bars = code128(code);
    const copies = Number(latin(p.copies));
    const price = shelfPrice(p.item);
    return {
      ...p,
      code,
      bars,
      price,
      valid: Number.isInteger(copies) && copies >= 1 && copies <= MAX_LABELS ? copies : 0,
      thin: !!bars && SIZES[size].width / (bars.length + 2 * QUIET_MODULES) < MIN_MODULE_MM,
    };
  });

  const total = rows.reduce((sum, r) => sum + (r.bars ? r.valid : 0), 0);
  const tooMany = total > MAX_LABELS;
  const labels: Label[] = tooMany
    ? []
    : rows.flatMap((r) =>
        r.bars
          ? Array<Label>(r.valid).fill({
              name: r.item.nameAr,
              code: r.code,
              bars: r.bars,
              price: withPrice && r.price ? `${money(r.price)} ${currency}` : null,
            })
          : [],
      );

  function add(item: Item) {
    setPicked((list) =>
      list.some((p) => p.item.id === item.id) ? list : [...list, { item, copies: '1' }],
    );
  }

  const { perSheet, w, h } = SIZES[size];
  const sheets: Label[][] = [];
  if (perSheet) {
    for (let i = 0; i < labels.length; i += perSheet) sheets.push(labels.slice(i, i + perSheet));
  }

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('ملصقات الباركود')}</h1>
          <p className="t-muted">
            {tr('يُطبع باركود الصنف، وإن لم يوجد يُطبع رمزه. السعر شامل الضريبة.')}
          </p>
        </div>
        <div className="t-row t-push">
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={labels.length === 0}
            onClick={() => window.print()}
          >
            {tr('طباعة', undefined, 'action')} {labels.length ? `(${labels.length})` : ''}
          </button>
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {tooMany ? (
        <Alert tone="bad" title={tr('الحد {MAX_LABELS} ملصق في المرة الواحدة.', { MAX_LABELS })} />
      ) : null}
      <section className="t-panel">
        <div className="t-panel-b" style={{ display: 'grid', gap: 12 }}>
          <ItemFinder search={search} onPick={add} />
          <div className="t-row" style={{ flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <SelectField
              label={tr('مقاس الملصق')}
              value={size}
              onChange={(e) => setSize(e.target.value as Size)}
            >
              {(Object.keys(SIZES) as Size[]).map((s) => (
                <option key={s} value={s}>
                  {tr(SIZES[s].name)}
                </option>
              ))}
            </SelectField>
            <label className="t-check">
              <input
                type="checkbox"
                checked={withPrice}
                onChange={(e) => setWithPrice(e.target.checked)}
              />
              {tr('إظهار السعر')}
            </label>
          </div>
        </div>
        {rows.length === 0 ? (
          <Empty title={tr('امسح صنفًا أو ابحث عنه لإضافته')} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الصنف')}</th>
                  <th>{tr('المطبوع')}</th>
                  <th className="n">{tr('السعر')}</th>
                  <th className="n">{tr('النسخ')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.item.id}>
                    <td>
                      {r.item.nameAr}
                      <span className="t-sub t-num">{r.item.sku}</span>
                    </td>
                    <td className="t-num">
                      {r.code}
                      {!r.bars ? (
                        <span className="t-error">
                          {tr('لا يمكن طباعته كباركود: استخدم حروفًا إنجليزية وأرقامًا')}
                        </span>
                      ) : r.thin ? (
                        <span className="t-error">
                          {tr('طويل على هذا المقاس وقد لا يقرؤه الماسح: اختر مقاسًا أكبر')}
                        </span>
                      ) : null}
                    </td>
                    <td className="n t-num">
                      {r.price ? money(r.price) : <span className="t-muted">{tr('بدون')}</span>}
                    </td>
                    <td className="n">
                      <input
                        className="t-input"
                        style={{ width: 90 }}
                        inputMode="numeric"
                        aria-label={tr('عدد نسخ {nameAr}', { nameAr: r.item.nameAr })}
                        aria-invalid={!r.valid}
                        value={r.copies}
                        onChange={(e) =>
                          setPicked((list) =>
                            list.map((p) =>
                              p.item.id === r.item.id ? { ...p, copies: e.target.value } : p,
                            ),
                          )
                        }
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm"
                        onClick={() =>
                          setPicked((list) => list.filter((p) => p.item.id !== r.item.id))
                        }
                      >
                        {tr('إزالة')}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {labels.length ? (
        <PrintPortal page={perSheet ? 'size: A4; margin: 0;' : `size: ${w}mm ${h}mm; margin: 0;`}>
          {perSheet
            ? sheets.map((sheet, i) => (
                <div className="lbl-sheet" key={i}>
                  {sheet.map((label, j) => (
                    <LabelView key={j} label={label} size={size} />
                  ))}
                </div>
              ))
            : labels.map((label, i) => <LabelView key={i} label={label} size={size} />)}
        </PrintPortal>
      ) : null}
    </>
  );
}
