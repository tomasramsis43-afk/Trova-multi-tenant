'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { today } from '../../lib/ledger';
import { PAYOUT_ERRORS } from '../../lib/messages/clinic';
import { errorText, grid, Pending, useLoad } from '../purchases/common';
import { latin } from '../sales/common';
import { Alert, Empty, Field, SelectField } from '../ui';
import { BASIS, KIND, PAY, ROLE, ruleText } from './payout-data';

interface Rules {
  rules: {
    id: string;
    kind: string;
    role: string | null;
    service: string | null;
    mode: string;
    value: string;
    basis: string;
    effectiveFrom: string;
  }[];
  tests: { id: string; name: string; kind: string }[];
  procedures: { id: string; name: string }[];
}

/** What the doctor earns. Rules are added with a starting day, never edited. */
export function PayoutRules({ doctorId, manage }: { doctorId: string; manage: boolean }) {
  const rules = useLoad(() => api<Rules>(`${PAY}/${doctorId}/rules`), doctorId, PAYOUT_ERRORS);
  const [kind, setKind] = useState('visit');
  const [role, setRole] = useState('surgeon');
  const [named, setNamed] = useState('');
  const [mode, setMode] = useState('percent');
  const [value, setValue] = useState('');
  const [basis, setBasis] = useState('collected');
  const [from, setFrom] = useState(today());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!rules.data) return <Pending error={rules.error} retry={rules.reload} />;

  const services =
    kind === 'operation' ? rules.data.procedures : rules.data.tests.filter((t) => t.kind === kind);
  const valid = mode === 'none' || /^\d{1,12}(\.\d{1,2})?$/.test(value);

  async function add() {
    setBusy(true);
    setError(null);
    try {
      await api(`${PAY}/${doctorId}/rules`, {
        method: 'POST',
        body: {
          kind,
          ...(kind === 'operation' ? { role } : {}),
          ...(named ? { [kind === 'operation' ? 'procedureId' : 'testId']: named } : {}),
          mode,
          value: mode === 'none' ? '0' : value,
          basis,
          effectiveFrom: from,
        },
      });
      setValue('');
      rules.reload();
    } catch (err) {
      setError(errorText(err, PAYOUT_ERRORS));
    }
    setBusy(false);
  }

  const options = (map: Record<string, string>) =>
    Object.entries(map).map(([k, v]) => (
      <option key={k} value={k}>
        {tr(v)}
      </option>
    ));

  return (
    <section className="t-panel">
      {manage ? (
        <form
          className="t-panel-b"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) void add();
          }}
        >
          {error ? <Alert tone="bad" title={error} /> : null}
          <div style={grid}>
            <SelectField
              label={tr('نوع الخدمة')}
              value={kind}
              onChange={(e) => {
                setKind(e.target.value);
                setNamed('');
              }}
            >
              {options(KIND)}
            </SelectField>
            {kind === 'operation' ? (
              <SelectField
                label={tr('دور الطبيب')}
                value={role}
                onChange={(e) => setRole(e.target.value)}
              >
                {options(ROLE)}
              </SelectField>
            ) : null}
            {kind !== 'visit' ? (
              <SelectField
                label={tr('خدمة محددة (اختياري)')}
                value={named}
                onChange={(e) => setNamed(e.target.value)}
              >
                <option value="">{tr('كل خدمات النوع')}</option>
                {services.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </SelectField>
            ) : null}
            <SelectField
              label={tr('الحساب')}
              value={mode}
              onChange={(e) => setMode(e.target.value)}
            >
              <option value="percent">{tr('نسبة %')}</option>
              <option value="fixed">{tr('مبلغ ثابت لكل خدمة')}</option>
              <option value="none">{tr('إنهاء القاعدة')}</option>
            </SelectField>
            {mode !== 'none' ? (
              <Field
                label={mode === 'percent' ? tr('النسبة %') : tr('المبلغ')}
                inputMode="decimal"
                dir="ltr"
                value={value}
                onChange={(e) => setValue(latin(e.target.value))}
              />
            ) : null}
            <SelectField
              label={tr('أساس الاستحقاق')}
              value={basis}
              onChange={(e) => setBasis(e.target.value)}
            >
              {options(BASIS)}
            </SelectField>
            <Field
              label={tr('تسري من تاريخ الخدمة')}
              type="date"
              value={from}
              onChange={(e) => e.target.value && setFrom(e.target.value)}
            />
          </div>
          {kind === 'lab' || kind === 'imaging' ? (
            <p className="t-hint">
              {tr(
                'قد تحظر الأنظمة المنظِّمة للمنشأة منح نسبة مقابل طلب التحاليل أو الأشعة. تأكّد من ذلك قبل إضافة القاعدة.',
              )}
            </p>
          ) : null}
          <button type="submit" className="t-btn t-btn-primary" disabled={busy || !valid}>
            {tr('إضافة القاعدة')}
          </button>
        </form>
      ) : null}
      {!rules.data.rules.length ? (
        <Empty title={tr('لا توجد قواعد، فلا تُحسب مستحقات')} icon="info" />
      ) : (
        <ul className="t-list">
          {rules.data.rules.map((r) => (
            <li key={r.id} className="t-list-row">
              <span>
                <strong>
                  {tr(KIND[r.kind] ?? r.kind)}
                  {r.service ? `: ${r.service}` : ''}
                </strong>
                <span className="t-muted" style={{ display: 'block' }}>
                  {r.role ? `${tr(ROLE[r.role] ?? r.role)} · ` : ''}
                  {tr(BASIS[r.basis] ?? r.basis)} · {tr('من')}{' '}
                  <bdi>{formatDate(r.effectiveFrom)}</bdi>
                </span>
              </span>
              <span className="t-push">
                <bdi>{ruleText(r)}</bdi>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
