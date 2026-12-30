'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { isEn, tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { latin } from '../inventory/common';
import { DialogButtons, errorText, grid, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import {
  CONSENT_KIND,
  type ConsentKind,
  type ConsentSetup,
  type ConsentTemplate,
} from './consent-data';
import { CLN } from './data';

/** Consent forms and the switch, on the clinic's setup screen. */
export function ConsentTemplatesPanel() {
  const setup = useLoad(() => api<ConsentSetup>(`${CLN}/consent-templates`), '', CLINIC_ERRORS);
  const [edit, setEdit] = useState<ConsentTemplate | 'new' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(path: string, method: 'POST' | 'PATCH' | 'PUT', body: object) {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/${path}`, { method, body });
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
    setup.reload();
    setBusy(false);
  }

  const data = setup.data;
  // Nothing from a server without consents.
  if (!data?.rows) return null;
  const have = new Set(data.rows.map((r) => r.kind));
  const missing = data.starters.filter((s) => !have.has(s.kind));
  return (
    <section className="t-panel" aria-labelledby="h-consents" style={{ marginTop: 16 }}>
      <div className="t-panel-h">
        <h2 id="h-consents">{tr('نماذج إقرارات الموافقة')}</h2>
        <button type="button" className="t-btn t-btn-ghost t-push" onClick={() => setEdit('new')}>
          {tr('نموذج جديد')}
        </button>
      </div>
      <div className="t-panel-b" style={{ display: 'grid', gap: 12 }}>
        <Alert
          tone="warn"
          title={tr(
            'يجب أن يراجع المسؤول القانوني أو الطبي في المنشأة نصوص النماذج قبل استعمالها.',
          )}
        />
        <label className="t-check">
          <input
            type="checkbox"
            checked={data.requireConsent}
            disabled={busy}
            onChange={(e) =>
              void send('consent-settings', 'PUT', { requireConsent: e.target.checked })
            }
          />
          {tr('اشتراط إقرار موقّع قبل بدء العملية')}
        </label>
        {error ? <Alert tone="bad" title={error} /> : null}
        {missing.length ? (
          <div className="t-row" style={{ flexWrap: 'wrap', gap: 8 }}>
            {missing.map((s) => (
              <button
                key={s.kind}
                type="button"
                className="t-btn t-btn-secondary"
                disabled={busy}
                onClick={() => void send('consent-templates/starters', 'POST', { kind: s.kind })}
              >
                {tr('إضافة نموذج {kind}', { kind: tr(CONSENT_KIND[s.kind]) })}
              </button>
            ))}
          </div>
        ) : null}
        <ul>
          {data.rows.map((r) => (
            <li key={r.id} className="t-row" style={{ flexWrap: 'wrap', gap: 8 }}>
              <b>{isEn() ? r.titleEn : r.titleAr}</b>
              <span className="t-muted">
                {tr(CONSENT_KIND[r.kind])} · {tr('الصلاحية {n} يومًا', { n: r.validityDays })}
              </span>
              {r.isActive ? null : <span className="t-badge is-bad">{tr('موقوف')}</span>}
              <button type="button" className="t-linkbtn" onClick={() => setEdit(r)}>
                {tr('تعديل')}
              </button>
              <button
                type="button"
                className="t-linkbtn"
                disabled={busy}
                onClick={() =>
                  void send(`consent-templates/${r.id}`, 'PATCH', { isActive: !r.isActive })
                }
              >
                {r.isActive ? tr('إيقاف') : tr('تفعيل')}
              </button>
            </li>
          ))}
        </ul>
      </div>
      {edit ? (
        <TemplateDialog
          template={edit === 'new' ? null : edit}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            setup.reload();
          }}
        />
      ) : null}
    </section>
  );
}

function TemplateDialog({
  template: t,
  onClose,
  onSaved,
}: {
  template: ConsentTemplate | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [kind, setKind] = useState<ConsentKind>(t?.kind ?? 'other');
  const [titleAr, setTitleAr] = useState(t?.titleAr ?? '');
  const [titleEn, setTitleEn] = useState(t?.titleEn ?? '');
  const [bodyAr, setBodyAr] = useState(t?.bodyAr ?? '');
  const [bodyEn, setBodyEn] = useState(t?.bodyEn ?? '');
  const [days, setDays] = useState(String(t?.validityDays ?? 30));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const validDays = /^\d{1,3}$/.test(days) && Number(days) >= 1 && Number(days) <= 365;
  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/consent-templates${t ? `/${t.id}` : ''}`, {
        method: t ? 'PATCH' : 'POST',
        body: {
          ...(t ? {} : { kind }),
          titleAr: titleAr.trim(),
          titleEn: titleEn.trim(),
          bodyAr: bodyAr.trim(),
          bodyEn: bodyEn.trim() || null,
          validityDays: Number(days),
        },
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={t ? tr('تعديل النموذج') : tr('نموذج جديد')}
      wide
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !titleAr.trim() || !titleEn.trim() || !bodyAr.trim() || !validDays}
          label={tr('حفظ')}
          onSave={() => void save()}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <div style={grid}>
        {t ? null : (
          <SelectField
            label={tr('النوع')}
            value={kind}
            onChange={(e) => setKind(e.target.value as ConsentKind)}
          >
            {(Object.keys(CONSENT_KIND) as ConsentKind[]).map((k) => (
              <option key={k} value={k}>
                {tr(CONSENT_KIND[k])}
              </option>
            ))}
          </SelectField>
        )}
        <Field
          label={tr('مدة الصلاحية بالأيام')}
          inputMode="numeric"
          dir="ltr"
          value={days}
          onChange={(e) => setDays(latin(e.target.value))}
        />
        <Field
          label={tr('العنوان بالعربية')}
          maxLength={200}
          value={titleAr}
          onChange={(e) => setTitleAr(e.target.value)}
        />
        <Field
          label={tr('العنوان بالإنجليزية')}
          maxLength={200}
          dir="ltr"
          value={titleEn}
          onChange={(e) => setTitleEn(e.target.value)}
        />
      </div>
      {(
        [
          ['consent-body-ar', tr('النص بالعربية'), bodyAr, setBodyAr, 'rtl'],
          ['consent-body-en', tr('النص بالإنجليزية (اختياري)'), bodyEn, setBodyEn, 'ltr'],
        ] as const
      ).map(([id, label, value, set, dir]) => (
        <div key={id} className="t-field">
          <label className="t-label" htmlFor={id}>
            {label}
          </label>
          <textarea
            id={id}
            dir={dir}
            className="t-input"
            rows={6}
            maxLength={8000}
            value={value}
            onChange={(e) => set(e.target.value)}
          />
        </div>
      ))}
    </Dialog>
  );
}
