'use client';

import dynamic from 'next/dynamic';
import { useState } from 'react';
import { DIST, useDistributionAccess } from '../../../../components/distribution/data';
import { errorText, Pending, useLoad } from '../../../../components/purchases/common';
import { Alert, Empty, Field } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { tr } from '../../../../lib/i18n';
import { DISTRIBUTION_ERRORS } from '../../../../lib/messages/distribution';

const AreaDialog = dynamic(
  () => import('../../../../components/distribution/area-dialog').then((m) => m.AreaDialog),
  { ssr: false },
);

interface Coverage {
  month: string;
  areas: {
    id: string | null;
    name: string | null;
    customers: number;
    onRoute: number;
    visited: number;
    bought: number;
  }[];
  uncovered: { id: string; code: string; nameAr: string; district: string | null }[];
}

export default function AreasPage() {
  const { may, writable } = useDistributionAccess();
  const manage = may('setup.manage') && writable;
  const [month, setMonth] = useState('');
  const load = useLoad(
    () => api<Coverage>(`${DIST}/coverage${month ? `?month=${month}` : ''}`),
    month,
    DISTRIBUTION_ERRORS,
  );
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function act(path: string, method: 'POST' | 'DELETE', body?: unknown) {
    setError(null);
    try {
      await api(`${DIST}${path}`, { method, ...(body ? { body } : {}) });
      load.reload();
      return true;
    } catch (err) {
      setError(errorText(err, DISTRIBUTION_ERRORS));
      return false;
    }
  }

  const uncoveredCount = load.data?.areas.reduce((n, a) => n + a.customers - a.onRoute, 0) ?? 0;

  return (
    <>
      <div className="t-ph">
        <h1>{tr('المناطق والتغطية')}</h1>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {manage ? (
        <form
          className="t-row"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            void act('/areas', 'POST', { name: name.trim() }).then((ok) => ok && setName(''));
          }}
        >
          <Field
            label={tr('منطقة جديدة')}
            maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <button type="submit" className="t-btn t-btn-primary" disabled={!name.trim()}>
            {tr('إضافة')}
          </button>
        </form>
      ) : null}
      {!load.data ? (
        <Pending error={load.error} retry={load.reload} />
      ) : (
        <>
          <Field
            label={tr('الشهر')}
            type="month"
            value={month || load.data.month}
            onChange={(e) => setMonth(e.target.value)}
          />
          <section className="t-panel">
            <div className="t-tablewrap">
              <table className="t-table t-cardlist">
                <thead>
                  <tr>
                    <th>{tr('المنطقة')}</th>
                    <th>{tr('العملاء')}</th>
                    <th>{tr('على خط سير')}</th>
                    <th>{tr('تمت زيارتهم')}</th>
                    <th>{tr('اشتروا')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {load.data.areas.map((a) => (
                    <tr key={a.id ?? 'none'}>
                      <td data-label={tr('المنطقة')} className="c-title">
                        {a.name ?? tr('بدون منطقة')}
                      </td>
                      <td data-label={tr('العملاء')}>{a.customers}</td>
                      <td data-label={tr('على خط سير')}>{a.onRoute}</td>
                      <td data-label={tr('تمت زيارتهم')}>{a.visited}</td>
                      <td data-label={tr('اشتروا')}>{a.bought}</td>
                      <td>
                        {manage && a.id ? (
                          <>
                            <button
                              type="button"
                              className="t-btn t-btn-ghost"
                              onClick={() => setEditing({ id: a.id!, name: a.name! })}
                            >
                              {tr('العملاء')}
                            </button>
                            <button
                              type="button"
                              className="t-btn t-btn-ghost"
                              onClick={() => {
                                if (window.confirm(tr('حذف المنطقة؟ لا يُحذف أي عميل.'))) {
                                  void act(`/areas/${a.id}`, 'DELETE');
                                }
                              }}
                            >
                              {tr('حذف')}
                            </button>
                          </>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          <section className="t-panel t-panel-b">
            <h2>{tr('عملاء بلا خط سير')}</h2>
            {uncoveredCount > load.data.uncovered.length ? (
              <p className="t-muted">
                {tr('تظهر أول {shown} من {count}.', {
                  shown: load.data.uncovered.length,
                  count: uncoveredCount,
                })}
              </p>
            ) : null}
            {load.data.uncovered.length ? (
              <ul className="t-list">
                {load.data.uncovered.map((c) => (
                  <li key={c.id} className="t-list-row">
                    {c.nameAr} <span className="t-muted">{c.district ?? ''}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty title={tr('كل العملاء على خط سير.')} icon="info" />
            )}
          </section>
        </>
      )}
      {editing ? (
        <AreaDialog
          area={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load.reload();
          }}
        />
      ) : null}
    </>
  );
}
