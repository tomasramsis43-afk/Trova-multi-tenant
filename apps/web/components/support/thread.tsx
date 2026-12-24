'use client';

import { useState, type FormEvent } from 'react';
import { formatDateTime } from '../../lib/format';
import type { TicketDetail } from '../../lib/help/support';
import { Alert } from '../ui';
import { tr } from '../../lib/i18n';

/** One ticket's messages with a reply box; both the company and support use it. */
export function Thread({
  ticket,
  mine,
  onReply,
  onClose,
  templates,
}: {
  ticket: TicketDetail;
  /** Which side is reading: its own messages are labelled "أنت". */
  mine: 'company' | 'support';
  onReply: (body: string) => Promise<string | null>;
  onClose: () => void;
  /** Ready answers, for the support side. */
  templates?: { id: string; title: string; body: string }[];
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    const failed = await onReply(text);
    setError(failed);
    if (!failed) setText('');
    setBusy(false);
  }

  return (
    <section className="t-panel">
      <div className="t-panel-b" style={{ display: 'grid', gap: 12 }}>
        {ticket.messages.map((m) => (
          <article key={m.id}>
            <b>
              {m.fromSupport === (mine === 'support')
                ? tr('أنت')
                : m.fromSupport
                  ? tr('دعم Trova')
                  : tr('العميل')}
            </b>{' '}
            <span className="t-muted" style={{ fontSize: 12 }}>
              {formatDateTime(m.createdAt)}
            </span>
            <p style={{ whiteSpace: 'pre-wrap', margin: '4px 0 0' }}>{m.body}</p>
          </article>
        ))}
        <form onSubmit={send} style={{ display: 'grid', gap: 8 }}>
          {error ? <Alert tone="bad" title={error} /> : null}
          {templates?.length ? (
            <select
              className="t-select"
              aria-label={tr('قالب رد')}
              value=""
              onChange={(e) => {
                const picked = templates.find((t) => t.id === e.target.value);
                if (picked) setText((was) => (was ? `${was}\n${picked.body}` : picked.body));
              }}
            >
              <option value="">{tr('قالب رد')}</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
          ) : null}
          <label className="t-label" htmlFor="reply">
            {tr('ردك')}
          </label>
          <textarea
            id="reply"
            className="t-textarea"
            rows={4}
            maxLength={4000}
            value={text}
            onChange={(e) => setText(e.target.value)}
            required
          />
          <div className="t-row">
            <button type="submit" className="t-btn t-btn-primary" disabled={busy}>
              {tr('إرسال')}
            </button>
            {ticket.status !== 'closed' ? (
              <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
                {tr('إغلاق التذكرة')}
              </button>
            ) : null}
          </div>
        </form>
      </div>
    </section>
  );
}
