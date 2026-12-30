'use client';

import { compare } from '@trova/money';
import Link from 'next/link';
import { useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { formatAmount, formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { PRESCRIPTION_ERRORS } from '../../lib/messages/pharmacy';
import { canCompany } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { ageOf, GENDER } from '../clinic/data';
import { latin } from '../inventory/common';
import { errorText, grid, Pending, useLoad } from '../purchases/common';
import { Alert, Field, SelectField } from '../ui';
import { Warnings, type Warning } from './interactions';
import { EMPTY_RX, RxFields, rxBody, type Rx } from './rx-fields';
import { describeDrug, PHARM, shortQty } from './data';

interface Choice {
  itemId: string;
  name: string;
  strength: string | null;
  form: string | null;
  qty: string;
  sellable: boolean;
  allergyHit: boolean;
}

interface Line {
  lineId: string;
  drug: string;
  dose: string | null;
  frequency: string | null;
  duration: string | null;
  note: string | null;
  qty: string | null;
  state: 'none' | 'partial' | 'done';
  dispensed: string;
  remaining: string | null;
  itemId: string | null;
  allergyHit: boolean;
  options: Choice[];
}

interface Detail {
  date: string;
  doctor: string;
  patient: {
    name: string;
    fileNo: string;
    phone: string | null;
    birthDate: string | null;
    gender: 'male' | 'female' | null;
    allergies: string | null;
    chronic: string | null;
    weight: number | null;
  };
  policy: { insurer: string; copayPercent: number; valid: boolean; expired: boolean } | null;
  lines: Line[];
  dispenses: {
    id: string;
    date: string;
    invoiceId: string;
    number: string;
    live: boolean;
    insured: boolean;
    items: { name: string; qty: string }[];
  }[];
  warehouseId: string | null;
  warehouses: {
    id: string;
    nameAr: string;
    accounts: { id: string; code: string; nameAr: string }[];
  }[];
}

interface Quote {
  warnings?: Warning[];
  lines: { itemId: string; name: string; qty: string; lotCode?: string; amount: string }[];
  total: string;
  patientShare: string;
  insurerShare: string;
}

/** What the pharmacist chose for one line; anything not set follows the prescription. */
interface Pick {
  checked?: boolean;
  item?: { itemId: string; name: string };
  qty?: string;
  reviewed?: boolean;
}

interface Found {
  itemId: string;
  name: string;
  ingredient: string | null;
  strength: string | null;
  form: string | null;
  qty: string;
}

const qtyOk = (v: string) => /^\d{1,9}(\.\d{1,4})?$/.test(v) && Number(v) > 0;

/** A medicine for a line written as free text, or in place of one with no choices. */
function Search({
  warehouseId,
  drug,
  onPick,
}: {
  warehouseId: string;
  drug: string;
  onPick: (d: Found) => void;
}) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Found[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function find() {
    if (!q.trim()) return;
    setError(null);
    try {
      const query = new URLSearchParams({ warehouseId, q: q.trim() });
      setFound(await api<Found[]>(`${PHARM}/prescriptions/items?${query}`));
    } catch (err) {
      setError(errorText(err, PRESCRIPTION_ERRORS));
    }
  }
  return (
    <>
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
          aria-label={tr('ابحث عن صنف لصرف {drug}', { drug })}
          placeholder={tr('ابحث بالاسم أو المادة الفعالة أو الباركود')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <button type="submit" className="t-btn t-btn-secondary">
          {tr('بحث')}
        </button>
      </form>
      {error ? <Alert tone="bad" title={error} /> : null}
      {found ? (
        <div className="t-row">
          {found.length ? (
            found.slice(0, 8).map((d) => (
              <button
                type="button"
                key={d.itemId}
                className="t-btn t-btn-ghost t-btn-sm"
                style={{ height: 'auto', whiteSpace: 'normal' }}
                onClick={() => {
                  onPick(d);
                  setFound(null);
                }}
              >
                <span style={{ textAlign: 'start' }}>
                  <bdi>{d.name}</bdi> · <bdi>{describeDrug(d)}</bdi> · {tr('المتوفر')}:{' '}
                  <bdi>{shortQty(d.qty)}</bdi>
                </span>
              </button>
            ))
          ) : (
            <span className="t-muted">{tr('لا توجد نتائج')}</span>
          )}
        </div>
      ) : null}
    </>
  );
}

/** One prescription at the counter: what to hand over, who pays, and what was handed before. */
export function Prescription({ visitId, onBack }: { visitId: string; onBack: () => void }) {
  const { access } = useSession();
  const invoices = canCompany(access, 'sales.invoices.view');
  const [warehouse, setWarehouse] = useState('');
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  /** Lines the server found an allergy on with the item chosen. */
  const [flagged, setFlagged] = useState<string[]>([]);
  const [insured, setInsured] = useState(false);
  const [approvalNo, setApprovalNo] = useState('');
  /** Null until typed: it then starts from the visit's doctor and patient. */
  const [typed, setRx] = useState<Rx | null>(null);
  const [accountId, setAccountId] = useState('');
  /** The bill shown, with the id its sale is sent under: sending it again sells once. */
  const [quote, setQuote] = useState<(Quote & { requestId: string }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ invoiceId: string; number: string } | null>(null);
  const load = useLoad(
    () =>
      api<Detail>(
        `${PHARM}/prescriptions/${visitId}${warehouse ? `?warehouseId=${warehouse}` : ''}`,
      ),
    `${visitId} ${warehouse}`,
    PRESCRIPTION_ERRORS,
  );
  const d = load.data;

  const back = (
    <button type="button" className="t-btn t-btn-ghost t-push" onClick={onBack}>
      {tr('رجوع إلى القائمة')}
    </button>
  );
  if (!d) {
    return (
      <>
        <div className="t-ph">{back}</div>
        <Pending error={load.error} retry={load.reload} />
      </>
    );
  }

  const rx = typed ?? { ...EMPTY_RX, doctor: d.doctor, recipientName: d.patient.name };
  const at = warehouse || d.warehouseId || '';
  const accounts = d.warehouses.find((w) => w.id === at)?.accounts ?? [];
  const account = accounts.some((a) => a.id === accountId) ? accountId : (accounts[0]?.id ?? '');
  const age = ageOf(d.patient.birthDate, d.date);
  const byInsurance = insured && !!d.policy?.valid;

  const view = d.lines.map((line) => {
    const pick = picks[line.lineId] ?? {};
    const first = line.options.find((o) => o.sellable);
    const item = pick.item ?? (first && { itemId: first.itemId, name: first.name });
    const option = line.options.find((o) => o.itemId === item?.itemId);
    const open = line.state !== 'done';
    const checked = open && !!item && (pick.checked ?? true);
    const qty = latin(pick.qty ?? shortQty(line.remaining ?? '1')).trim();
    const hit = line.allergyHit || !!option?.allergyHit || flagged.includes(line.lineId);
    return { line, pick, item, option, open, checked, qty, hit };
  });
  const chosen = view.filter((v) => v.checked);
  const ready =
    !!at && chosen.length > 0 && chosen.every((v) => qtyOk(v.qty) && (!v.hit || v.pick.reviewed));

  /** Anything that changes the bill makes the one shown stale. */
  const changed = () => {
    setQuote(null);
    setError(null);
    setDone(null);
  };
  const set = (lineId: string, patch: Pick) => {
    setPicks((all) => ({ ...all, [lineId]: { ...all[lineId], ...patch } }));
    changed();
  };
  const body = () => ({
    warehouseId: at,
    insured: byInsurance,
    lines: chosen.map((v) => ({
      lineId: v.line.lineId,
      itemId: v.item!.itemId,
      qty: v.qty,
      ...(v.hit && v.pick.reviewed ? { allergyAck: true } : {}),
    })),
  });

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'ALLERGY_WARNING') {
        setFlagged((all) => [...all, String(err.details.lineId)]);
      }
      setError(errorText(err, PRESCRIPTION_ERRORS));
      setQuote(null);
    }
    setBusy(false);
  }
  const price = () =>
    run(async () => {
      const q = await api<Quote>(`${PHARM}/prescriptions/${visitId}/quote`, {
        method: 'POST',
        body: body(),
      });
      setQuote({ ...q, requestId: crypto.randomUUID() });
    });
  const sell = () =>
    run(async () => {
      const made = await api<{ invoiceId: string; number: string }>(
        `${PHARM}/prescriptions/${visitId}/dispense`,
        {
          method: 'POST',
          body: {
            ...body(),
            requestId: quote!.requestId,
            ...(compare(quote!.patientShare, '0') > 0 ? { accountId: account } : {}),
            ...(byInsurance && approvalNo.trim() ? { approvalNo: approvalNo.trim() } : {}),
            ...(rxBody(rx) ? { rx: rxBody(rx) } : {}),
            total: quote!.total,
            patientShare: quote!.patientShare,
            picked: quote!.lines.map(({ itemId, qty, lotCode }) => ({
              itemId,
              qty,
              ...(lotCode ? { lotCode } : {}),
            })),
          },
        },
      );
      setDone(made);
      setQuote(null);
      setPicks({});
      setFlagged([]);
      setApprovalNo('');
      setRx(null);
      load.reload();
    });

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{d.patient.name}</h1>
          <p className="t-muted">
            <bdi>{d.patient.fileNo}</bdi>
            {age === null ? null : <> · {tr('العمر: {n}', { n: age })}</>}
            {d.patient.gender ? <> · {tr(GENDER[d.patient.gender])}</> : null}
            {d.patient.weight ? <> · {tr('الوزن: {n} كجم', { n: d.patient.weight })}</> : null}
            {d.patient.phone ? (
              <>
                {' '}
                · <bdi dir="ltr">{d.patient.phone}</bdi>
              </>
            ) : null}
          </p>
          <p className="t-muted">
            {d.doctor} · <bdi>{formatDate(d.date)}</bdi>
          </p>
        </div>
        {back}
      </div>
      <Alert
        tone={d.patient.allergies ? 'bad' : 'warn'}
        title={`${tr('الحساسية')}: ${d.patient.allergies ?? tr('لم تُسجَّل في الملف')}`}
      />
      {d.patient.chronic ? (
        <Alert tone="warn" title={`${tr('أمراض مزمنة')}: ${d.patient.chronic}`} />
      ) : null}
      {done ? (
        <Alert tone="info" title={tr('تم الصرف بفاتورة {number}', { number: done.number })}>
          {invoices ? (
            <Link href={`/sales/invoices/${done.invoiceId}`}>{tr('عرض الفاتورة')}</Link>
          ) : null}
        </Alert>
      ) : null}
      {error ? <Alert tone="bad" title={error} /> : null}

      <section className="t-panel">
        <div className="t-panel-h">
          <h2>{tr('الأدوية المطلوبة')}</h2>
        </div>
        <div className="t-panel-b" style={{ display: 'grid', gap: 16 }}>
          {d.warehouses.length > 1 ? (
            <SelectField
              label={tr('المستودع')}
              value={at}
              onChange={(e) => {
                setWarehouse(e.target.value);
                changed();
              }}
            >
              {d.warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.nameAr}
                </option>
              ))}
            </SelectField>
          ) : null}
          {view.map(({ line, pick, item, option, open, checked, qty, hit }) => (
            <div key={line.lineId} role="group" aria-label={line.drug}>
              <label className="t-row">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={!open || !item}
                  onChange={(e) => set(line.lineId, { checked: e.target.checked })}
                />
                <b>
                  <bdi>{line.drug}</bdi>
                </b>
                {line.state === 'done' ? (
                  <span className="t-badge is-ok">{tr('صُرفت')}</span>
                ) : line.state === 'partial' ? (
                  <span className="t-badge is-warn">{tr('صُرف جزء منها')}</span>
                ) : null}
              </label>
              <p className="t-muted">
                {[line.dose, line.frequency, line.duration, line.note]
                  .filter(Boolean)
                  .map((t, i) => (
                    <span key={i}>
                      {i ? ' · ' : ''}
                      <bdi>{t}</bdi>
                    </span>
                  ))}
                {line.qty ? (
                  <>
                    {line.dose || line.frequency || line.duration || line.note ? ' · ' : ''}
                    {tr('المطلوب {qty}، صُرف منه {given}', {
                      qty: shortQty(line.qty),
                      given: shortQty(line.dispensed),
                    })}
                  </>
                ) : null}
              </p>
              {open ? (
                <>
                  <div style={grid}>
                    {line.options.length ? (
                      <SelectField
                        label={tr('الصنف')}
                        value={item?.itemId ?? ''}
                        onChange={(e) => {
                          const o = line.options.find((x) => x.itemId === e.target.value)!;
                          set(line.lineId, {
                            item: { itemId: o.itemId, name: o.name },
                            reviewed: false,
                          });
                        }}
                      >
                        {line.options.map((o) => (
                          <option key={o.itemId} value={o.itemId} disabled={!o.sellable}>
                            {[o.name, o.strength, o.form].filter(Boolean).join(' · ')} ·{' '}
                            {tr('المتوفر')}: {shortQty(o.qty)}
                          </option>
                        ))}
                      </SelectField>
                    ) : item ? (
                      <p>
                        <bdi>{item.name}</bdi>
                      </p>
                    ) : null}
                    {item ? (
                      <Field
                        label={tr('الكمية المصروفة')}
                        inputMode="decimal"
                        dir="ltr"
                        value={pick.qty ?? qty}
                        error={checked && !qtyOk(qty) ? tr('رقم غير صحيح') : null}
                        onChange={(e) => set(line.lineId, { qty: e.target.value })}
                      />
                    ) : null}
                  </div>
                  {line.options.length && !item ? (
                    <p className="t-muted">
                      {tr('لا يمكن بيع هذا الصنف. راجع سعر البيع والضريبة في شاشة الأصناف.')}
                    </p>
                  ) : null}
                  {option && Number(option.qty) < Number(qty) ? (
                    <p className="t-muted">{tr('المتوفر أقل من الكمية المطلوبة.')}</p>
                  ) : null}
                  {!line.itemId ? (
                    <Search
                      warehouseId={at}
                      drug={line.drug}
                      onPick={(f) =>
                        set(line.lineId, {
                          item: { itemId: f.itemId, name: f.name },
                          checked: true,
                          reviewed: false,
                        })
                      }
                    />
                  ) : null}
                  {hit ? (
                    <Alert tone="bad" title={tr('هذا الدواء يطابق حساسية مسجّلة للمريض.')}>
                      <label className="t-row">
                        <input
                          type="checkbox"
                          checked={!!pick.reviewed}
                          onChange={(e) => set(line.lineId, { reviewed: e.target.checked })}
                        />
                        {tr('راجعت الحساسية مع الطبيب أو المريض')}
                      </label>
                    </Alert>
                  ) : null}
                </>
              ) : null}
            </div>
          ))}
        </div>
      </section>

      {view.some((v) => v.open) && access.subscription.writable ? (
        <section className="t-panel">
          <div className="t-panel-h">
            <h2>{tr('الدفع')}</h2>
          </div>
          <div className="t-panel-b" style={{ display: 'grid', gap: 12 }}>
            <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
              <legend className="t-label">{tr('طريقة الدفع')}</legend>
              <div className="t-row">
                <label className="t-row">
                  <input
                    type="radio"
                    name="pay"
                    checked={!byInsurance}
                    onChange={() => {
                      setInsured(false);
                      changed();
                    }}
                  />
                  {tr('نقدي')}
                </label>
                <label className="t-row">
                  <input
                    type="radio"
                    name="pay"
                    checked={byInsurance}
                    disabled={!d.policy?.valid}
                    onChange={() => {
                      setInsured(true);
                      changed();
                    }}
                  />
                  {tr('تأمين')}
                </label>
              </div>
            </fieldset>
            <p className="t-muted">
              {!d.policy ? (
                tr('لا توجد وثيقة تأمين في ملف المريض.')
              ) : (
                <>
                  <bdi>{d.policy.insurer}</bdi>:{' '}
                  {d.policy.valid
                    ? tr('نسبة تحمل المريض {n}%', { n: d.policy.copayPercent })
                    : d.policy.expired
                      ? tr('وثيقة التأمين منتهية.')
                      : tr('شركة التأمين موقوفة.')}
                </>
              )}
            </p>
            {byInsurance ? (
              <Field
                label={tr('رقم الموافقة (اختياري)')}
                value={approvalNo}
                maxLength={60}
                onChange={(e) => setApprovalNo(e.target.value)}
              />
            ) : null}
            {quote ? (
              <div data-testid="split">
                {quote.lines.map((l, i) => (
                  <div key={i} className="t-row">
                    <span>
                      <bdi>{l.name}</bdi> × <bdi>{shortQty(l.qty)}</bdi>
                      {l.lotCode ? (
                        <>
                          {' · '}
                          <bdi className="t-muted">{l.lotCode}</bdi>
                        </>
                      ) : null}
                    </span>
                    <span className="t-num t-push">{formatAmount(l.amount)}</span>
                  </div>
                ))}
                <p>
                  {tr('الإجمالي')}: <bdi>{formatAmount(quote.total)}</bdi>
                </p>
                <p>
                  <b>
                    {tr('يدفع المريض')}: <bdi>{formatAmount(quote.patientShare)}</bdi>
                  </b>
                </p>
                {byInsurance ? (
                  <p>
                    {tr('على التأمين')}: <bdi>{formatAmount(quote.insurerShare)}</bdi>
                  </p>
                ) : null}
                {compare(quote.patientShare, '0') > 0 ? (
                  <SelectField
                    label={tr('استلام المبلغ في')}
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
                <Warnings list={quote.warnings} />
                <RxFields value={rx} onChange={setRx} />
                <button
                  type="button"
                  className="t-btn t-btn-primary"
                  disabled={busy || (compare(quote.patientShare, '0') > 0 && !account)}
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
                {tr('احسب الإجمالي')}
              </button>
            )}
          </div>
        </section>
      ) : null}

      {d.dispenses.length ? (
        <section className="t-panel">
          <div className="t-panel-h">
            <h2>{tr('ما صُرف من قبل')}</h2>
          </div>
          <div className="t-panel-b" style={{ display: 'grid', gap: 8 }}>
            {d.dispenses.map((s) => (
              <div key={s.id} className="t-row">
                <bdi>{formatDate(s.date)}</bdi>
                {invoices ? (
                  <Link href={`/sales/invoices/${s.invoiceId}`}>
                    <bdi>{s.number}</bdi>
                  </Link>
                ) : (
                  <bdi>{s.number}</bdi>
                )}
                <span>
                  {s.items.map((i, n) => (
                    <span key={n}>
                      {n ? ' · ' : ''}
                      <bdi>{i.name}</bdi> × <bdi>{shortQty(i.qty)}</bdi>
                    </span>
                  ))}
                </span>
                {s.insured ? <span className="t-badge is-info">{tr('تأمين')}</span> : null}
                {s.live ? null : <span className="t-badge is-bad">{tr('ملغاة')}</span>}
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </>
  );
}
