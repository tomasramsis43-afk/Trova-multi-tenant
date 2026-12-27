'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api } from '../../lib/api';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { errorText, grid, Pending, useLoad } from '../purchases/common';
import { Alert, SelectField } from '../ui';
import { CLN, type BillingSettings } from './data';
import { tr } from '../../lib/i18n';

/** Which service and tax a visit fee is billed as. */
export function BillingSettingsPanel() {
  const state = useLoad(() => api<BillingSettings>(`${CLN}/billing-settings`), '', CLINIC_ERRORS);
  const [item, setItem] = useState<string | null>(null);
  const [tax, setTax] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const s = state.data;
  const itemId = item ?? s?.serviceItemId ?? '';
  const taxId = tax ?? s?.taxCodeId ?? '';

  async function save() {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await api(`${CLN}/billing-settings`, {
        method: 'PUT',
        body: { serviceItemId: itemId, taxCodeId: taxId },
      });
      setSaved(true);
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
    setBusy(false);
  }

  return (
    <section className="t-panel" aria-labelledby="h-billing">
      <div className="t-panel-h">
        <h2 id="h-billing">{tr('تحصيل الكشف')}</h2>
      </div>
      <div className="t-panel-b">
        {!s ? (
          <Pending error={state.error} retry={state.reload} />
        ) : (
          <>
            {error ? <Alert tone="bad" title={error} /> : null}
            {saved ? <Alert tone="info" title={tr('تم الحفظ')} /> : null}
            {!s.items.length ? (
              <p>
                <Link href="/inventory/items">{tr('أضف صنف خدمة باسم «كشف» أولًا')}</Link>
              </p>
            ) : null}
            <div style={grid}>
              <SelectField
                label={tr('خدمة الكشف')}
                value={itemId}
                onChange={(e) => setItem(e.target.value)}
              >
                <option value="">{tr('اختر')}</option>
                {s.items.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.nameAr}
                  </option>
                ))}
              </SelectField>
              <SelectField
                label={tr('الضريبة')}
                value={taxId}
                onChange={(e) => setTax(e.target.value)}
              >
                <option value="">{tr('اختر')}</option>
                {s.taxCodes.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.nameAr}
                  </option>
                ))}
              </SelectField>
            </div>
            <button
              type="button"
              className="t-btn t-btn-secondary"
              disabled={busy || !itemId || !taxId}
              onClick={() => void save()}
            >
              {tr('حفظ')}
            </button>
          </>
        )}
      </div>
    </section>
  );
}
