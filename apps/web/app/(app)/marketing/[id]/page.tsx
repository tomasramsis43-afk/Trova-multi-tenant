'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { CampaignDialog } from '../../../../components/marketing/campaign-dialog';
import {
  audienceText,
  CHANNEL_NAME,
  MKT,
  PAUSE_REASON,
  RECIPIENT_STATUS,
  STATUS,
  type Campaign,
  type Recipient,
} from '../../../../components/marketing/data';
import {
  ConfirmDialog,
  errorText,
  Pending,
  useLoad,
} from '../../../../components/purchases/common';
import { Alert, Field } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { MARKETING_ERRORS } from '../../../../lib/messages/marketing';
import { useSession } from '../../../../lib/session';

interface Page {
  total: number;
  pageSize: number;
  recipients: Recipient[];
}

export default function CampaignPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { access } = useSession();
  const can = (p: string) => access.permissions.includes(`marketing.campaigns.${p}`);
  const campaign = useLoad(() => api<Campaign>(`${MKT}/campaigns/${id}`), id, MARKETING_ERRORS);
  const c = campaign.data;
  const [page, setPage] = useState(1);
  const listed = Boolean(c && c.status !== 'draft' && c.status !== 'scheduled' && can('send'));
  const recipients = useLoad(
    () =>
      listed
        ? api<Page>(`${MKT}/campaigns/${id}/recipients?page=${page}`)
        : Promise.resolve({ total: 0, pageSize: 1, recipients: [] } as Page),
    `${id}|${page}|${listed}`,
    MARKETING_ERRORS,
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'bad' | 'info'; text: string } | null>(null);
  const [dialog, setDialog] = useState<'edit' | 'send' | 'cancel' | 'delete' | null>(null);
  const [when, setWhen] = useState('');
  /** A WhatsApp link the browser would not open by itself. */
  const [blocked, setBlocked] = useState<string | null>(null);

  const reload = () => {
    campaign.reload();
    recipients.reload();
  };

  async function act(fn: () => Promise<string | void>) {
    setBusy(true);
    setMessage(null);
    try {
      const done = await fn();
      if (done) setMessage({ tone: 'info', text: done });
      setDialog(null);
    } catch (err) {
      setMessage({ tone: 'bad', text: errorText(err, MARKETING_ERRORS) });
      setDialog(null);
    }
    setBusy(false);
    reload();
  }

  const post = (path: string, body: object = {}) =>
    api<Record<string, unknown>>(`${MKT}/campaigns/${id}/${path}`, { method: 'POST', body });

  function openWhatsApp(r: Recipient) {
    // Opened before the request so the browser does not block it as a popup.
    const tab = window.open('', '_blank');
    setBlocked(null);
    void act(async () => {
      try {
        const res = await post(`recipients/${r.id}/whatsapp`);
        if (res.optedOut) {
          tab?.close();
          return `${r.name} أوقف الرسائل، فتخطيناه.`;
        }
        if (tab) {
          tab.opener = null;
          tab.location.href = res.url as string;
        } else {
          setBlocked(res.url as string);
        }
      } catch (err) {
        tab?.close();
        throw err;
      }
    });
  }

  if (!c) return <Pending error={campaign.error} retry={campaign.reload} />;
  const pages = recipients.data
    ? Math.max(1, Math.ceil(recipients.data.total / recipients.data.pageSize))
    : 1;

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{c.name}</h1>
          <p className="t-muted">
            <Link href="/marketing">الحملات</Link> · {CHANNEL_NAME[c.channel]} ·{' '}
            {audienceText(c.audience)}
          </p>
        </div>
        <div className="t-row t-push">
          <span className={`t-badge ${STATUS[c.status].tone}`}>{STATUS[c.status].text}</span>
          {c.status === 'draft' && can('manage') ? (
            <>
              <button
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() => setDialog('edit')}
              >
                تعديل
              </button>
              <button
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() => setDialog('delete')}
              >
                حذف
              </button>
            </>
          ) : null}
          {c.status === 'draft' && can('send') ? (
            <>
              {c.channel === 'email' ? (
                <button
                  type="button"
                  className="t-btn t-btn-secondary"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      const r = await post('test');
                      return `أُرسلت تجربة إلى ${r.to as string}.`;
                    })
                  }
                >
                  أرسل تجربة لبريدي
                </button>
              ) : null}
              <button
                type="button"
                className="t-btn t-btn-primary"
                onClick={() => setDialog('send')}
              >
                إرسال
              </button>
            </>
          ) : null}
          {c.status === 'paused' && can('send') ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await post('resume');
                })
              }
            >
              استئناف
            </button>
          ) : null}
          {['scheduled', 'sending', 'paused'].includes(c.status) && can('send') ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => setDialog('cancel')}
            >
              {c.status === 'scheduled' ? 'إلغاء الموعد' : 'إيقاف الإرسال'}
            </button>
          ) : null}
        </div>
      </div>
      {message ? <Alert tone={message.tone} title={message.text} /> : null}
      {c.pausedReason ? (
        <Alert tone="warn" title={PAUSE_REASON[c.pausedReason] ?? c.pausedReason} />
      ) : null}
      {blocked ? (
        <Alert tone="info" title="المتصفح منع فتح النافذة.">
          <a href={blocked} target="_blank" rel="noopener noreferrer">
            افتح الرسالة في واتساب
          </a>
        </Alert>
      ) : null}
      {c.status === 'scheduled' && c.scheduledAt ? (
        <Alert
          tone="info"
          title={`موعد الإرسال: ${new Date(c.scheduledAt).toLocaleString('ar-EG')}`}
        />
      ) : null}
      {c.status === 'sending' && c.channel === 'whatsapp' ? (
        <Alert tone="info" title="افتح كل رسالة في واتساب، وأرسلها، ثم اضغط «تم الإرسال»." />
      ) : null}

      <section className="t-panel" style={{ padding: 16 }}>
        {c.subject ? <b>{c.subject}</b> : null}
        <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: '8px 0 0' }}>
          {c.body}
        </p>
      </section>

      {listed ? (
        <section className="t-panel">
          <p className="t-muted" style={{ padding: '12px 16px 0' }}>
            أُرسلت {c.counts.sent}، بالانتظار {c.counts.pending}، فشلت {c.counts.failed}، متوقفون{' '}
            {c.counts.skipped}
          </p>
          {!recipients.data ? (
            <Pending error={recipients.error} retry={recipients.reload} />
          ) : (
            <div className="t-tablewrap">
              <table className="t-table">
                <thead>
                  <tr>
                    <th>الاسم</th>
                    <th>العنوان</th>
                    <th>الحالة</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {recipients.data.recipients.map((r) => (
                    <tr key={r.id}>
                      <td>{r.name}</td>
                      <td dir="ltr">{r.address}</td>
                      <td>
                        <span className={`t-badge ${RECIPIENT_STATUS[r.status].tone}`}>
                          {RECIPIENT_STATUS[r.status].text}
                        </span>
                        {r.error ? <div className="t-hint">{r.error}</div> : null}
                      </td>
                      <td>
                        {c.status === 'sending' &&
                        c.channel === 'whatsapp' &&
                        r.status === 'pending' ? (
                          <div className="t-row">
                            <button
                              type="button"
                              className="t-btn t-btn-secondary"
                              disabled={busy}
                              onClick={() => openWhatsApp(r)}
                            >
                              فتح واتساب
                            </button>
                            <button
                              type="button"
                              className="t-btn t-btn-primary"
                              disabled={busy}
                              onClick={() =>
                                void act(async () => {
                                  await post(`recipients/${r.id}/sent`);
                                })
                              }
                            >
                              تم الإرسال
                            </button>
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {pages > 1 ? (
            <div className="t-row" style={{ padding: 12 }}>
              <button
                type="button"
                className="t-btn t-btn-secondary"
                disabled={page <= 1}
                onClick={() => setPage(page - 1)}
              >
                السابق
              </button>
              <span className="t-muted">
                {page} من {pages}
              </span>
              <button
                type="button"
                className="t-btn t-btn-secondary"
                disabled={page >= pages}
                onClick={() => setPage(page + 1)}
              >
                التالي
              </button>
            </div>
          ) : null}
        </section>
      ) : null}

      {dialog === 'edit' ? (
        <CampaignDialog
          campaign={c}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            reload();
          }}
        />
      ) : null}
      {dialog === 'send' ? (
        <ConfirmDialog
          title="إرسال الحملة"
          confirm={when ? 'جدولة' : 'إرسال الآن'}
          busy={busy}
          onClose={() => setDialog(null)}
          onConfirm={() =>
            void act(async () => {
              await post('send', when ? { scheduledAt: new Date(when).toISOString() } : {});
            })
          }
        >
          <p>تأكد أن من ستراسلهم وافقوا على استقبال رسائلك. لا يمكن استرجاع رسالة أُرسلت.</p>
          <Field
            label="موعد لاحق (اختياري)"
            type="datetime-local"
            value={when}
            onChange={(e) => setWhen(e.target.value)}
          />
        </ConfirmDialog>
      ) : null}
      {dialog === 'cancel' ? (
        <ConfirmDialog
          title={c.status === 'scheduled' ? 'إلغاء الموعد' : 'إيقاف الإرسال'}
          confirm="تأكيد"
          danger
          busy={busy}
          onClose={() => setDialog(null)}
          onConfirm={() =>
            void act(async () => {
              await post('cancel');
            })
          }
        >
          <p>
            {c.status === 'scheduled'
              ? 'ترجع الحملة مسودة.'
              : 'لا تُرسل الرسائل المتبقية، ولا يمكن استئناف الحملة.'}
          </p>
        </ConfirmDialog>
      ) : null}
      {dialog === 'delete' ? (
        <ConfirmDialog
          title="حذف المسودة"
          confirm="حذف"
          danger
          busy={busy}
          onClose={() => setDialog(null)}
          onConfirm={() =>
            void (async () => {
              setBusy(true);
              try {
                await api(`${MKT}/campaigns/${id}`, { method: 'DELETE' });
                router.push('/marketing');
              } catch (err) {
                setMessage({ tone: 'bad', text: errorText(err, MARKETING_ERRORS) });
                setDialog(null);
                setBusy(false);
              }
            })()
          }
        >
          <p>تُحذف «{c.name}» نهائيًا.</p>
        </ConfirmDialog>
      ) : null}
    </>
  );
}
