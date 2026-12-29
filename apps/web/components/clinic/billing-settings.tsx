'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api } from '../../lib/api';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { errorText, grid, Pending, useLoad } from '../purchases/common';
import { Alert, Field, SelectField } from '../ui';
import { latin } from '../inventory/common';
import { suits } from '../../lib/sector-screens';
import { CLN, useClinicAccess, type BillingSettings } from './data';
import { tr } from '../../lib/i18n';

/** Which service and tax a visit fee is billed as. */
export function BillingSettingsPanel() {
  const state = useLoad(() => api<BillingSettings>(`${CLN}/billing-settings`), '', CLINIC_ERRORS);
  const [item, setItem] = useState<string | null>(null);
  const [tax, setTax] = useState<string | null>(null);
  const [fee, setFee] = useState<string | null>(null);
  const { access } = useClinicAccess();
  const emergencies = suits('clinic-emergency', access);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const s = state.data;
  const itemId = item ?? s?.serviceItemId ?? '';
  const taxId = tax ?? s?.taxCodeId ?? '';
  const emergencyFee = fee ?? s?.emergencyFee ?? '';
  const feeOk = !emergencyFee || /^\d{1,12}(\.\d{1,3})?$/.test(emergencyFee);

  async function save() {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await api(`${CLN}/billing-settings`, {
        method: 'PUT',
        body: {
          serviceItemId: itemId,
          taxCodeId: taxId,
          ...(emergencies ? { emergencyFee: emergencyFee || null } : {}),
        },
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
              {emergencies ? (
                <Field
                  label={tr('رسوم كشف الطوارئ')}
                  hint={tr('شامل الضريبة. إذا تُركت فارغة تُحصّل رسوم كشف الطبيب.')}
                  inputMode="decimal"
                  dir="ltr"
                  value={emergencyFee}
                  onChange={(e) => setFee(latin(e.target.value))}
                />
              ) : null}
            </div>
            <button
              type="button"
              className="t-btn t-btn-secondary"
              disabled={busy || !itemId || !taxId || !feeOk}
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
