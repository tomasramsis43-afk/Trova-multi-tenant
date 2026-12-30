'use client';

import { compare } from '@trova/money';
import { useState } from 'react';
import { api } from '../../lib/api';
import { formatAmount } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { PHARMACY_ERRORS } from '../../lib/messages/pharmacy';
import { latin } from '../inventory/common';
import { errorText, grid, Pending, useLoad } from '../purchases/common';
import { Alert, Field, SelectField } from '../ui';
import { latin as digitsOf } from '../sales/common';
import { Warnings } from './interactions';
import { EMPTY_RX, RxFields, rxBody, type Rx } from './rx-fields';
import { describeDrug, PHARM, shortQty, type DispenseQuote, type Drug, type Insurer } from './data';

interface Options {
  warehouses: {
    id: string;
    nameAr: string;
    accounts: { id: string; code: string; nameAr: string }[];
  }[];
}

type Found = Pick<Drug, 'itemId' | 'name' | 'ingredient' | 'strength' | 'form' | 'qty'>;

interface Line {
  itemId: string;
  name: string;
  qty: string;
}

/** One dispensing on insurance: the medicines, the split as the server works it out, the money. */
export function Dispense({ insurers, onSold }: { insurers: Insurer[]; onSold: () => void }) {
  const options = useLoad(() => api<Options>(`${PHARM}/insurance/options`), '', PHARMACY_ERRORS);
  const [insurerId, setInsurerId] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [patientName, setPatientName] = useState('');
  const [memberNo, setMemberNo] = useState('');
  const [patientPhone, setPatientPhone] = useState('');
  const [approvalNo, setApprovalNo] = useState('');
  const [rx, setRx] = useState<Rx>(EMPTY_RX);
  const [percent, setPercent] = useState('');
  const [search, setSearch] = useState('');
  const [found, setFound] = useState<Found[] | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  /** The split shown, with the id its sale is sent under: sending it again sells once. */
  const [quote, setQuote] = useState<(DispenseQuote & { requestId: string }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const insurer = insurerId || insurers[0]!.id;
  const warehouse = warehouseId || options.data?.warehouses[0]?.id || '';
  const accounts = options.data?.warehouses.find((w) => w.id === warehouse)?.accounts ?? [];
  const account = accounts.some((a) => a.id === accountId) ? accountId : (accounts[0]?.id ?? '');
  const share = latin(percent);
  const shareOk = share === '' || (/^\d{1,3}$/.test(share) && Number(share) <= 100);
  const qtyOk = (v: string) => /^\d{1,9}(\.\d{1,4})?$/.test(latin(v)) && Number(latin(v)) > 0;
  const ready = lines.length > 0 && lines.every((l) => qtyOk(l.qty)) && shareOk && !!warehouse;

  /** Anything that changes the bill makes the split shown stale. */
  const changed = () => {
    setQuote(null);
    setError(null);
    setDone(null);
  };
  const body = () => ({
    insurerId: insurer,
    warehouseId: warehouse,
    ...(share !== '' ? { copayPercent: Number(share) } : {}),
    lines: lines.map((l) => ({ itemId: l.itemId, qty: latin(l.qty) })),
  });

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(errorText(err, PHARMACY_ERRORS));
    }
    setBusy(false);
  }
  const find = () =>
    run(async () => {
      const q = search.trim();
      if (!q) return;
      const query = new URLSearchParams({ warehouseId: warehouse, q });
      setFound(await api<Found[]>(`${PHARM}/insurance/items?${query}`));
    });
  const price = () =>
    run(async () => {
      const q = await api<DispenseQuote>(`${PHARM}/insurance/quote`, {
        method: 'POST',
        body: body(),
      });
      setQuote({ ...q, requestId: crypto.randomUUID() });
    });
  const sell = () =>
    run(async () => {
      const made = await api<{ number: string }>(`${PHARM}/insurance/sales`, {
        method: 'POST',
        body: {
          ...body(),
          requestId: quote!.requestId,
          patientName: patientName.trim(),
          ...(memberNo.trim() ? { memberNo: memberNo.trim() } : {}),
          ...(patientPhone.trim() ? { patientPhone: digitsOf(patientPhone.trim()) } : {}),
          ...(approvalNo.trim() ? { approvalNo: approvalNo.trim() } : {}),
          ...(compare(quote!.patientShare, '0') > 0 ? { accountId: account } : {}),
          ...(rxBody(rx) ? { rx: rxBody(rx) } : {}),
          total: quote!.total,
          patientShare: quote!.patientShare,
          picked: quote!.lines.map(({ itemId, qty, lotCode }) => ({
            itemId,
            qty,
            ...(lotCode ? { lotCode } : {}),
          })),
        },
      });
      setLines([]);
      setQuote(null);
      setPatientName('');
      setMemberNo('');
      setPatientPhone('');
      setApprovalNo('');
      setRx(EMPTY_RX);
      setPercent('');
      setFound(null);
      setSearch('');
      setDone(tr('تم الصرف بفاتورة {number}.', { number: made.number }));
      onSold();
    });

  if (!options.data) return <Pending error={options.error} retry={options.reload} />;
  return (
    <section className="t-panel" aria-labelledby="h-dispense">
      <div className="t-panel-h">
        <h2 id="h-dispense">{tr('صرف جديد')}</h2>
      </div>
      <div className="t-panel-b">
        {done ? <Alert tone="info" title={done} /> : null}
        {error ? <Alert tone="bad" title={error} /> : null}
        <div style={grid}>
          <SelectField
            label={tr('شركة التأمين')}
            value={insurer}
            onChange={(e) => {
              setInsurerId(e.target.value);
              changed();
            }}
          >
            {insurers.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
              </option>
            ))}
          </SelectField>
          <Field
            label={tr('اسم المريض')}
            value={patientName}
            onChange={(e) => setPatientName(e.target.value)}
          />
          <Field
            label={tr('جوال المريض (لملفه الدوائي)')}
            inputMode="numeric"
            value={patientPhone}
            onChange={(e) => setPatientPhone(e.target.value)}
          />
          <Field
            label={tr('رقم العضوية (اختياري)')}
            value={memberNo}
            onChange={(e) => setMemberNo(e.target.value)}
          />
          <Field
            label={tr('رقم الموافقة (اختياري)')}
            value={approvalNo}
            onChange={(e) => setApprovalNo(e.target.value)}
          />
          <Field
            label={tr('نسبة تحمل مختلفة (اختياري)')}
            inputMode="numeric"
            value={percent}
            onChange={(e) => {
              setPercent(e.target.value);
              changed();
            }}
          />
          {options.data.warehouses.length > 1 ? (
            <SelectField
              label={tr('المستودع')}
              value={warehouse}
              onChange={(e) => {
                setWarehouseId(e.target.value);
                changed();
              }}
            >
              {options.data.warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.nameAr}
                </option>
              ))}
            </SelectField>
          ) : null}
        </div>
        <form
          className="t-row"
          onSubmit={(e) => {
            e.preventDefault();
            void find();
          }}
        >
          <input
            type="search"
            className="t-input"
            aria-label={tr('ابحث بالاسم أو المادة الفعالة أو الباركود')}
            placeholder={tr('ابحث بالاسم أو المادة الفعالة أو الباركود')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <button type="submit" className="t-btn t-btn-secondary" disabled={busy}>
            {tr('بحث')}
          </button>
        </form>
        {found ? (
          <div className="t-row">
            {found.length ? (
              found.slice(0, 8).map((d) => (
                <button
                  type="button"
                  key={d.itemId}
                  className="t-btn t-btn-ghost t-btn-sm"
                  disabled={lines.some((l) => l.itemId === d.itemId)}
                  onClick={() => {
                    setLines([...lines, { itemId: d.itemId, name: d.name, qty: '1' }]);
                    changed();
                  }}
                >
                  {d.name} · {describeDrug(d)} · {tr('المتوفر')}: {shortQty(d.qty)}
                </button>
              ))
            ) : (
              <span className="t-muted">{tr('لا توجد نتائج')}</span>
            )}
          </div>
        ) : null}
        {lines.map((l) => (
          <div key={l.itemId} className="t-row">
            <b>{l.name}</b>
            <input
              className="t-input t-num t-push"
              style={{ maxWidth: 96 }}
              inputMode="decimal"
              aria-label={tr('كمية {name}', { name: l.name })}
              value={l.qty}
              onChange={(e) => {
                setLines(
                  lines.map((x) => (x.itemId === l.itemId ? { ...x, qty: e.target.value } : x)),
                );
                changed();
              }}
            />
            <button
              type="button"
              className="t-btn t-btn-icon t-btn-ghost"
              aria-label={tr('حذف {name}', { name: l.name })}
              onClick={() => {
                setLines(lines.filter((x) => x.itemId !== l.itemId));
                changed();
              }}
            >
              ×
            </button>
          </div>
        ))}
        {quote ? (
          <div data-testid="split">
            <Warnings list={quote.warnings} />
            {quote.lines.map((l, i) => (
              <div key={i} className="t-row">
                <span>
                  {l.name} × {shortQty(l.qty)}
                  {l.lotCode ? <bdi className="t-muted"> {l.lotCode}</bdi> : null}
                </span>
                <span className="t-num t-push">{formatAmount(l.amount)}</span>
              </div>
            ))}
            <p>
              {tr('الإجمالي {total}: يدفع المريض {patient}، وعلى التأمين {insurer}.', {
                total: formatAmount(quote.total),
                patient: formatAmount(quote.patientShare),
                insurer: formatAmount(quote.insurerShare),
              })}
            </p>
            {compare(quote.patientShare, '0') > 0 ? (
              <SelectField
                label={tr('استلام تحمل المريض في')}
                value={account}
                onChange={(e) => setAccountId(e.target.value)}
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} {a.nameAr}
                  </option>
                ))}
              </SelectField>
            ) : null}
            <RxFields value={rx} onChange={setRx} />
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={busy || !patientName.trim()}
              onClick={() => void sell()}
            >
              {tr('تأكيد الصرف')}
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={busy || !ready}
            onClick={() => void price()}
          >
            {tr('احسب التحمل')}
          </button>
        )}
      </div>
    </section>
  );
}
