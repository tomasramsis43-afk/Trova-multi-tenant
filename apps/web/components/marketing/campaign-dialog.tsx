'use client';

import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { MARKETING_ERRORS } from '../../lib/messages/marketing';
import { useSession } from '../../lib/session';
import { DialogButtons, errorText, grid } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { MKT, type Audience, type Campaign, type Channel } from './data';
import { tr, trx } from '../../lib/i18n';

interface Preview {
  count: number;
  noAddress: number;
  optedOut: number;
  duplicates: number;
}

/** Writes a new campaign or edits a draft. */
export function CampaignDialog({
  campaign,
  onClose,
  onSaved,
}: {
  campaign?: Campaign;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const { access } = useSession();
  const sales = access.modules.includes('sales');
  const crm = access.modules.includes('crm');
  const was = campaign?.audience;
  const [form, setForm] = useState({
    name: campaign?.name ?? '',
    channel: (campaign?.channel ?? 'email') as Channel,
    subject: campaign?.subject ?? '',
    body: campaign?.body ?? 'مرحبًا {{الاسم}}،\n\n' /* i18n-ignore: customer message */,
    replyTo: campaign?.replyTo ?? '',
    source: (was?.source ?? (sales ? 'customers' : 'leads')) as Audience['source'],
    status: was?.source === 'leads' ? (was.status ?? '') : '',
    leadSource: was?.source === 'leads' ? (was.leadSource ?? '') : '',
  });
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);

  const audience: Audience =
    form.source === 'customers'
      ? { source: 'customers' }
      : {
          source: 'leads',
          ...(form.status ? { status: form.status as 'open' } : {}),
          ...(form.leadSource.trim() ? { leadSource: form.leadSource.trim() } : {}),
        };
  const key = `${form.channel}|${JSON.stringify(audience)}`;

  useEffect(() => {
    let stop = false;
    setPreview(null);
    const timer = setTimeout(() => {
      api<Preview>(`${MKT}/audience`, {
        method: 'POST',
        body: { channel: form.channel, audience },
      }).then(
        (p) => {
          if (stop) return;
          setPreview(p);
          setError(null);
        },
        (err) => !stop && setError(errorText(err, MARKETING_ERRORS)),
      );
    }, 300);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
    // `key` stands for the channel and the audience.
  }, [key]);

  const email = form.channel === 'email';
  const valid = Boolean(form.name.trim() && form.body.trim() && (!email || form.subject.trim()));

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const body = {
        name: form.name.trim(),
        channel: form.channel,
        subject: email ? form.subject.trim() : null,
        body: form.body.trim(),
        replyTo: email && form.replyTo.trim() ? form.replyTo.trim() : null,
        audience,
      };
      const saved = await api<{ id: string }>(
        campaign ? `${MKT}/campaigns/${campaign.id}` : `${MKT}/campaigns`,
        { method: campaign ? 'PUT' : 'POST', body },
      );
      onSaved(saved.id);
    } catch (err) {
      setError(errorText(err, MARKETING_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      wide
      title={campaign ? tr('تعديل الحملة') : tr('حملة جديدة')}
      onClose={onClose}
      footer={
        <DialogButtons onClose={onClose} disabled={busy || !valid} onSave={() => void submit()} />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <div style={grid}>
        <Field
          label={tr('اسم الحملة (لك أنت)')}
          maxLength={120}
          value={form.name}
          onChange={(e) => set({ name: e.target.value })}
        />
        <SelectField
          label={tr('القناة')}
          value={form.channel}
          onChange={(e) => set({ channel: e.target.value as Channel })}
        >
          <option value="email">{tr('بريد إلكتروني')}</option>
          <option value="whatsapp">{tr('واتساب (ترسلها بنفسك من هاتفك)')}</option>
        </SelectField>
        <SelectField
          label={tr('الجمهور')}
          value={form.source}
          onChange={(e) => set({ source: e.target.value as Audience['source'] })}
        >
          {sales ? <option value="customers">{tr('العملاء')}</option> : null}
          {crm ? <option value="leads">{tr('فرص البيع')}</option> : null}
        </SelectField>
        {form.source === 'leads' ? (
          <>
            <SelectField
              label={tr('حالة الفرص')}
              value={form.status}
              onChange={(e) => set({ status: e.target.value })}
            >
              <option value="">{tr('الكل')}</option>
              <option value="open">{tr('المفتوحة')}</option>
              <option value="won">{tr('الرابحة')}</option>
              <option value="lost">{tr('الخاسرة')}</option>
            </SelectField>
            <Field
              label={tr('مصدر الفرصة (اختياري)')}
              maxLength={100}
              value={form.leadSource}
              onChange={(e) => set({ leadSource: e.target.value })}
            />
          </>
        ) : null}
        <p className="t-muted" role="status">
          {preview
            ? tr('ستصل إلى {count} مستلم', { count: preview.count }) +
              (preview.noAddress
                ? tr('، {noAddress} بلا عنوان', { noAddress: preview.noAddress })
                : '') +
              (preview.duplicates
                ? tr('، {duplicates} مكرر', { duplicates: preview.duplicates })
                : '') +
              (preview.optedOut
                ? tr('، {optedOut} أوقفوا الرسائل', { optedOut: preview.optedOut })
                : '')
            : error
              ? tr('تعذر حساب المستلمين.')
              : tr('جارٍ حساب المستلمين…')}
        </p>
        {email ? (
          <>
            <Field
              label={tr('عنوان الرسالة')}
              maxLength={150}
              value={form.subject}
              onChange={(e) => set({ subject: e.target.value })}
            />
            <Field
              label={tr('الردود تصل إلى (اختياري)')}
              type="email"
              dir="ltr"
              value={form.replyTo}
              onChange={(e) => set({ replyTo: e.target.value })}
            />
          </>
        ) : null}
        <label className="t-field">
          <span className="t-label">{tr('نص الرسالة')}</span>
          <textarea
            className="t-input"
            rows={7}
            maxLength={5000}
            style={{ height: 'auto', padding: 10 }}
            value={form.body}
            onChange={(e) => set({ body: e.target.value })}
          />
          <span className="t-hint">
            {trx('استخدم {name} و{company}. رابط إيقاف الرسائل يضاف تلقائيًا في آخرها.', {
              name: '{{الاسم}}', // i18n-ignore: template variable
              company: '{{الشركة}}', // i18n-ignore
            })}
          </span>
        </label>
      </div>
    </Dialog>
  );
}
