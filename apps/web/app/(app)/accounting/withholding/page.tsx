'use client';

import { useState } from 'react';
import { grid, money, Pending, useLoad } from '../../../../components/purchases/common';
import { latin } from '../../../../components/inventory/common';
import { Alert, Field, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { messageFor } from '../../../../lib/errors';
import { formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { today } from '../../../../lib/ledger';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

const API = '/v1/accounting/withholding';

interface Setup {
  enabled: boolean;
  payableAccountId: string | null;
  receivableAccountId: string | null;
  rates: { id: string; name: string; rate: string; isActive: boolean }[];
  accounts: { id: string; code: string; nameAr: string; type: string }[];
}
interface Report {
  rows: {
    side: 'payable' | 'receivable';
    number: string;
    date: string;
    party: string;
    base: string;
    rate: string;
    rateName: string;
    withheld: string;
  }[];
  payableTotal: string;
  receivableTotal: string;
}

export default function WithholdingPage() {
  const { access } = useSession();
  const currency = access.company.baseCurrency;
  const manage = can(access, 'accounting.accounts.manage');
  const setup = useLoad(() => api<Setup>(API));
  const [from, setFrom] = useState(`${today().slice(0, 4)}-01-01`);
  const [to, setTo] = useState(today());
  const report = useLoad(
    async () =>
      can(access, 'accounting.reports.view')
        ? api<Report>(`${API}/report?from=${from}&to=${to}`)
        : null,
    `${from}|${to}`,
  );
  const [name, setName] = useState('');
  const [rate, setRate] = useState('');
  const [asking, setAsking] = useState<Partial<Setup> | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function send(path: string, method: 'PUT' | 'POST' | 'PATCH', body: object) {
    setError(null);
    try {
      await api(`${API}${path}`, { method, body });
      setup.reload();
      return true;
    } catch (err) {
      setError(messageFor(err));
      return false;
    }
  }

  if (!setup.data) return <Pending error={setup.error} retry={setup.reload} />;
  const s = setup.data;
  const form = { ...s, ...asking };
  const account = (
    label: string,
    key: 'payableAccountId' | 'receivableAccountId',
    type: string,
  ) => (
    <SelectField
      label={label}
      disabled={!manage}
      value={form[key] ?? ''}
      onChange={(e) => setAsking((a) => ({ ...a, [key]: e.target.value || null }))}
    >
      <option value="">{tr('لم يُحدد')}</option>
      {s.accounts
        .filter((a) => a.type === type)
        .map((a) => (
          <option key={a.id} value={a.id}>
            {a.code} {a.nameAr}
          </option>
        ))}
    </SelectField>
  );

  return (
    <>
      <div className="t-ph">
        <h1>{tr('ضريبة الخصم والاستقطاع')}</h1>
      </div>
      <Alert
        tone="warn"
        title={tr('لا توجد نسب جاهزة. راجع النسب والحسابات والمعالجة مع محاسبك قبل التفعيل.')}
      />
      {error ? <Alert tone="bad" title={error} /> : null}
      <section className="t-panel">
        <div className="t-panel-b" style={grid}>
          <label className="t-row">
            <input
              type="checkbox"
              disabled={!manage}
              checked={form.enabled}
              onChange={(e) => setAsking((a) => ({ ...a, enabled: e.target.checked }))}
            />
            {tr('مفعّلة')}
          </label>
          {account(tr('حساب المستقطع من الموردين (التزامات)'), 'payableAccountId', 'liability')}
          {account(tr('حساب المستقطع من العملاء (أصول)'), 'receivableAccountId', 'asset')}
        </div>
        {manage ? (
          <div className="t-panel-f">
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={!asking}
              onClick={async () => {
                const body = {
                  enabled: form.enabled,
                  payableAccountId: form.payableAccountId,
                  receivableAccountId: form.receivableAccountId,
                };
                if (await send('', 'PUT', body)) setAsking(null);
              }}
            >
              {tr('حفظ')}
            </button>
          </div>
        ) : null}
      </section>
      <RateList
        rates={s.rates}
        manage={manage}
        onToggle={(id, isActive) => void send(`/rates/${id}`, 'PATCH', { isActive })}
      />
      {manage ? (
        <section className="t-panel">
          <div className="t-panel-b" style={grid}>
            <Field
              label={tr('اسم النسبة')}
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <Field
              label={tr('النسبة %')}
              dir="ltr"
              inputMode="decimal"
              value={rate}
              onChange={(e) => setRate(latin(e.target.value))}
            />
            <button
              type="button"
              className="t-btn t-btn-secondary"
              style={{ alignSelf: 'end', justifySelf: 'start' }}
              disabled={!name.trim() || !(Number(rate) > 0)}
              onClick={async () => {
                if (await send('/rates', 'POST', { name: name.trim(), rate })) {
                  setName('');
                  setRate('');
                }
              }}
            >
              {tr('إضافة نسبة')}
            </button>
          </div>
        </section>
      ) : null}
      <section className="t-panel" aria-label={tr('تقرير الاستقطاع')}>
        <div className="t-panel-h">
          <h2>{tr('تقرير الاستقطاع')}</h2>
        </div>
        <div className="t-panel-b" style={grid}>
          <Field
            label={tr('من')}
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
          <Field label={tr('إلى')} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        {report.error ? <Alert tone="bad" title={report.error} /> : null}
        {report.data ? (
          <>
            <p className="t-panel-b">
              {tr('المستقطع من الموردين: {payable} · المستقطع من العملاء: {receivable}', {
                payable: money(report.data.payableTotal, currency),
                receivable: money(report.data.receivableTotal, currency),
              })}
            </p>
            <div className="t-tablewrap">
              <table className="t-table">
                <thead>
                  <tr>
                    <th>{tr('التاريخ')}</th>
                    <th>{tr('السند')}</th>
                    <th>{tr('الطرف')}</th>
                    <th>{tr('النسبة')}</th>
                    <th className="n">{tr('الخاضع')}</th>
                    <th className="n">{tr('المستقطع')}</th>
                  </tr>
                </thead>
                <tbody>
                  {report.data.rows.map((r, i) => (
                    <tr key={i}>
                      <td>{formatDate(r.date)}</td>
                      <td className="t-num">{r.number}</td>
                      <td>{r.party}</td>
                      <td>
                        {r.rateName} ({r.rate}%)
                      </td>
                      <td className="n t-num">{money(r.base, currency)}</td>
                      <td className="n t-num">{money(r.withheld, currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
      </section>
    </>
  );
}

function RateList({
  rates,
  manage,
  onToggle,
}: {
  rates: Setup['rates'];
  manage: boolean;
  onToggle: (id: string, isActive: boolean) => void;
}) {
  if (!rates.length) return null;
  return (
    <section className="t-panel" aria-label={tr('النسب')}>
      <ul className="t-list">
        {rates.map((r) => (
          <li key={r.id} className="t-list-row">
            <span style={{ flex: 1 }}>
              {r.name} <span className="t-num">{r.rate}%</span>
            </span>
            {manage ? (
              <button
                type="button"
                className="t-btn t-btn-ghost t-btn-sm"
                onClick={() => onToggle(r.id, !r.isActive)}
              >
                {r.isActive ? tr('إيقاف') : tr('تفعيل')}
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
