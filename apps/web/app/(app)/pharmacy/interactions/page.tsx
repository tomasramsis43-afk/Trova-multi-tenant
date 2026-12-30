'use client';

import { useState } from 'react';
import { PHARM } from '../../../../components/pharmacy/data';
import { SEVERITY, type Interaction } from '../../../../components/pharmacy/interactions';
import { errorText, grid, Pending, useLoad } from '../../../../components/purchases/common';
import { Alert, Empty, Field, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { tr } from '../../../../lib/i18n';
import { PHARMACY_ERRORS } from '../../../../lib/messages/pharmacy';
import { canCompany } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

interface Lists {
  own: (Interaction & { id: string })[];
  builtIn: Interaction[];
}

const EMPTY = { a: '', b: '', severity: 'major', note: '' };

export default function InteractionsPage() {
  const { access } = useSession();
  const manage = canCompany(access, 'pharmacy.drugs.manage') && access.subscription.writable;
  const load = useLoad(() => api<Lists>(`${PHARM}/interactions`), '', PHARMACY_ERRORS);
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<typeof EMPTY>) => setForm((f) => ({ ...f, ...patch }));

  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await work();
      load.reload();
    } catch (err) {
      setError(errorText(err, PHARMACY_ERRORS));
    }
    setBusy(false);
  }
  const add = () =>
    run(async () => {
      await api(`${PHARM}/interactions`, {
        method: 'POST',
        body: {
          a: form.a.trim(),
          b: form.b.trim(),
          severity: form.severity,
          note: form.note.trim() || null,
        },
      });
      setForm(EMPTY);
    });

  const row = (i: Interaction & { id?: string }) => (
    <tr key={i.id ?? `${i.a}|${i.b}`}>
      <td data-label={tr('المادتان')} className="c-title">
        <bdi>{i.a}</bdi> + <bdi>{i.b}</bdi>
      </td>
      <td data-label={tr('الدرجة')}>
        <span className={`t-badge ${i.severity === 'major' ? 'is-bad' : 'is-warn'}`}>
          {tr(SEVERITY[i.severity])}
        </span>
      </td>
      <td data-label={tr('ملاحظة')}>{i.note}</td>
      <td>
        {i.id && manage ? (
          <button
            type="button"
            className="t-btn t-btn-ghost t-btn-sm"
            disabled={busy}
            onClick={() =>
              void run(() => api(`${PHARM}/interactions/${i.id}`, { method: 'DELETE' }))
            }
          >
            {tr('حذف')}
          </button>
        ) : null}
      </td>
    </tr>
  );
  const table = (rows: (Interaction & { id?: string })[]) => (
    <div className="t-tablewrap">
      <table className="t-table t-cardlist">
        <thead>
          <tr>
            <th>{tr('المادتان')}</th>
            <th>{tr('الدرجة')}</th>
            <th>{tr('ملاحظة')}</th>
            <th />
          </tr>
        </thead>
        <tbody>{rows.map(row)}</tbody>
      </table>
    </div>
  );

  return (
    <>
      <div className="t-ph">
        <h1>{tr('تعارض الأدوية')}</h1>
      </div>
      <Alert tone="warn" title={tr('القائمة المدمجة أشهر التعارضات فقط، وليست مرجعًا كاملًا.')}>
        {tr('راجعها مع صيدلي، وأضف ما يلزم صيدليتك. التنبيه لا يمنع البيع.')}
      </Alert>
      {error ? <Alert tone="bad" title={error} /> : null}
      {!load.data ? (
        <Pending error={load.error} retry={load.reload} />
      ) : (
        <>
          <section className="t-panel" aria-labelledby="h-own">
            <div className="t-panel-h">
              <h2 id="h-own">{tr('ما أضافته صيدليتك')}</h2>
            </div>
            {manage ? (
              <div className="t-panel-b">
                <div style={grid}>
                  <Field
                    label={tr('المادة الفعالة الأولى')}
                    maxLength={120}
                    value={form.a}
                    onChange={(e) => set({ a: e.target.value })}
                  />
                  <Field
                    label={tr('المادة الفعالة الثانية')}
                    maxLength={120}
                    value={form.b}
                    onChange={(e) => set({ b: e.target.value })}
                  />
                  <SelectField
                    label={tr('الدرجة')}
                    value={form.severity}
                    onChange={(e) => set({ severity: e.target.value })}
                  >
                    <option value="major">{tr(SEVERITY.major)}</option>
                    <option value="moderate">{tr(SEVERITY.moderate)}</option>
                  </SelectField>
                  <Field
                    label={tr('ملاحظة (اختياري)')}
                    maxLength={300}
                    value={form.note}
                    onChange={(e) => set({ note: e.target.value })}
                  />
                </div>
                <button
                  type="button"
                  className="t-btn t-btn-primary"
                  disabled={busy || !form.a.trim() || !form.b.trim()}
                  onClick={() => void add()}
                >
                  {tr('إضافة')}
                </button>
              </div>
            ) : null}
            {load.data.own.length ? (
              table(load.data.own)
            ) : (
              <Empty title={tr('لم تُضِف تعارضات بعد')} />
            )}
          </section>
          <section className="t-panel" aria-labelledby="h-built">
            <div className="t-panel-h">
              <h2 id="h-built">{tr('القائمة المدمجة')}</h2>
            </div>
            {table(load.data.builtIn)}
          </section>
        </>
      )}
    </>
  );
}
