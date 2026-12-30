'use client';

import { useState } from 'react';
import { DIST, useDistributionAccess, type Shop } from '../../../../components/distribution/data';
import { errorText, Pending, useLoad } from '../../../../components/purchases/common';
import { Alert, Empty, Field, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { tr } from '../../../../lib/i18n';
import { ASSET_KINDS, DISTRIBUTION_ERRORS } from '../../../../lib/messages/distribution';

interface Asset {
  id: string;
  code: string;
  kind: string;
  description: string | null;
  serial: string | null;
  isActive: boolean;
  customer: { id: string; nameAr: string } | null;
  placedOn: string | null;
  moves: { date: string; customer: string | null; note: string | null }[];
}

export default function AssetsPage() {
  const { may, writable } = useDistributionAccess();
  const manage = may('setup.manage') && writable;
  const load = useLoad(() => api<Asset[]>(`${DIST}/assets`), '', DISTRIBUTION_ERRORS);
  const [q, setQ] = useState('');
  // The list offers a page of customers at a time: the search reaches the rest.
  const customers = useLoad(
    async () =>
      manage
        ? api<Shop[]>(`${DIST}/customers${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`)
        : [],
    `${manage}:${q}`,
    DISTRIBUTION_ERRORS,
  );
  const [code, setCode] = useState('');
  const [kind, setKind] = useState('fridge');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function act(path: string, body: unknown) {
    setError(null);
    try {
      await api(`${DIST}${path}`, { method: 'POST', body });
      load.reload();
      return true;
    } catch (err) {
      setError(errorText(err, DISTRIBUTION_ERRORS));
      return false;
    }
  }

  return (
    <>
      <div className="t-ph">
        <h1>{tr('الثلاجات والاستاندات')}</h1>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {manage ? (
        <form
          className="t-row"
          onSubmit={(e) => {
            e.preventDefault();
            if (!code.trim()) return;
            void act('/assets', {
              code: code.trim(),
              kind,
              ...(description.trim() ? { description: description.trim() } : {}),
            }).then((ok) => {
              if (!ok) return;
              setCode('');
              setDescription('');
            });
          }}
        >
          <Field
            label={tr('رمز الأصل')}
            maxLength={40}
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
          <SelectField label={tr('النوع')} value={kind} onChange={(e) => setKind(e.target.value)}>
            {Object.entries(ASSET_KINDS).map(([k, label]) => (
              <option key={k} value={k}>
                {tr(label)}
              </option>
            ))}
          </SelectField>
          <Field
            label={tr('الوصف (اختياري)')}
            maxLength={200}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
          <button type="submit" className="t-btn t-btn-primary" disabled={!code.trim()}>
            {tr('إضافة')}
          </button>
        </form>
      ) : null}
      {manage ? (
        <Field
          label={tr('ابحث عن عميل لنقل الأصل إليه')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      ) : null}
      {!load.data ? (
        <Pending error={load.error} retry={load.reload} />
      ) : load.data.length ? (
        <section className="t-panel">
          <ul className="t-list">
            {load.data.map((a) => (
              <li key={a.id} className="t-list-row t-row" style={{ flexWrap: 'wrap' }}>
                <span>
                  <strong>
                    {tr(ASSET_KINDS[a.kind]!)} {a.code}
                  </strong>
                  <span className="t-muted"> {a.description ?? ''}</span>
                  <br />
                  {!a.isActive
                    ? tr('مستبعد')
                    : a.customer
                      ? `${a.customer.nameAr} · ${a.placedOn}`
                      : tr('في المخزن')}
                  {a.moves.length > 1 ? (
                    <span className="t-muted" style={{ display: 'block' }}>
                      {a.moves
                        .map((m) => `${m.date}: ${m.customer ?? tr('في المخزن')}`)
                        .join(' · ')}
                    </span>
                  ) : null}
                </span>
                {manage && a.isActive ? (
                  <span className="t-row t-push">
                    <SelectField
                      label={tr('نقل إلى')}
                      value=""
                      onChange={(e) =>
                        void act(`/assets/${a.id}/move`, {
                          customerId: e.target.value === 'store' ? null : e.target.value,
                        })
                      }
                    >
                      <option value="">{tr('اختر')}</option>
                      {a.customer ? <option value="store">{tr('في المخزن')}</option> : null}
                      {customers.data
                        ?.filter((c) => c.id !== a.customer?.id)
                        .map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.nameAr}
                          </option>
                        ))}
                    </SelectField>
                    <button
                      type="button"
                      className="t-btn t-btn-ghost"
                      onClick={() => {
                        if (window.confirm(tr('استبعاد الأصل نهائيًا؟'))) {
                          void act(`/assets/${a.id}/move`, { customerId: null, retire: true });
                        }
                      }}
                    >
                      {tr('استبعاد')}
                    </button>
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <Empty title={tr('لا توجد أصول مسجلة.')} icon="info" />
      )}
    </>
  );
}
