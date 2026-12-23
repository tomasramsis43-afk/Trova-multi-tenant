'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Alert, Dialog, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { messageFor } from '../../../../lib/errors';
import { formatDateTime } from '../../../../lib/format';
import { CATEGORIES, STATUS, type Ticket } from '../../../../lib/help/support';
import { useSession } from '../../../../lib/session';
import { tr } from '../../../../lib/i18n';

const EMPTY = { category: 'question', subject: '', body: '' };

export default function TicketsPage() {
  const { access } = useSession();
  const router = useRouter();
  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setTickets(await api<Ticket[]>('/v1/support/tickets'));
      setError(null);
    } catch (err) {
      setError(messageFor(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, access.companyId]);

  async function send(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setDialogError(null);
    try {
      const { id } = await api<{ id: string }>('/v1/support/tickets', {
        method: 'POST',
        body: form,
      });
      router.push(`/help/tickets/${id}`);
    } catch (err) {
      setDialogError(messageFor(err));
      setBusy(false);
    }
  }

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('تذاكر الدعم')}</h1>
          <p className="t-muted">
            {access.isOwner ? tr('كل تذاكر الشركة.') : tr('التذاكر التي فتحتها.')}{' '}
            {tr('يصلك إشعار عند الرد.')}
          </p>
        </div>
        <div className="t-row t-push">
          <Link className="t-btn t-btn-ghost" href="/help">
            {tr('المساعدة')}
          </Link>
          <button
            type="button"
            className="t-btn t-btn-primary"
            onClick={() => {
              setForm(EMPTY);
              setDialogError(null);
              setOpen(true);
            }}
          >
            {tr('تذكرة جديدة')}
          </button>
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      <section className="t-panel">
        {!tickets ? (
          error ? null : (
            <Loading />
          )
        ) : tickets.length === 0 ? (
          <Empty title={tr('لا توجد تذاكر')} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الموضوع')}</th>
                  <th>{tr('النوع')}</th>
                  <th>{tr('الحالة')}</th>
                  <th>{tr('آخر رسالة')}</th>
                </tr>
              </thead>
              <tbody>
                {tickets.map((t) => (
                  <tr key={t.id}>
                    <td>
                      <Link href={`/help/tickets/${t.id}`}>{t.subject}</Link>
                    </td>
                    <td>{tr(CATEGORIES[t.category] ?? t.category)}</td>
                    <td>
                      <span className={`t-badge ${STATUS[t.status].badge}`}>
                        {tr(STATUS[t.status].label)}
                      </span>
                    </td>
                    <td>{formatDateTime(t.lastMessageAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {open ? (
        <Dialog
          title={tr('تذكرة دعم جديدة')}
          onClose={() => setOpen(false)}
          wide
          footer={
            <>
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setOpen(false)}>
                {tr('إلغاء')}
              </button>
              <button
                type="submit"
                form="ticket-form"
                className="t-btn t-btn-primary"
                disabled={busy}
              >
                {tr('إرسال')}
              </button>
            </>
          }
        >
          <form id="ticket-form" onSubmit={send} style={{ display: 'grid', gap: 12 }}>
            {dialogError ? <Alert tone="bad" title={dialogError} /> : null}
            <SelectField
              label={tr('النوع')}
              value={form.category}
              onChange={(e) => setForm({ ...form, category: e.target.value })}
            >
              {Object.entries(CATEGORIES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </SelectField>
            <Field
              label={tr('الموضوع')}
              value={form.subject}
              onChange={(e) => setForm({ ...form, subject: e.target.value })}
              minLength={3}
              maxLength={150}
              required
            />
            <div className="t-field">
              <label className="t-label" htmlFor="ticket-body">
                {tr('التفاصيل')}
              </label>
              <textarea
                id="ticket-body"
                className="t-textarea"
                rows={6}
                maxLength={4000}
                value={form.body}
                onChange={(e) => setForm({ ...form, body: e.target.value })}
                required
              />
              <span className="t-hint">{tr('لا تكتب كلمات مرور أو أرقام بطاقات.')}</span>
            </div>
          </form>
        </Dialog>
      ) : null}
    </>
  );
}
