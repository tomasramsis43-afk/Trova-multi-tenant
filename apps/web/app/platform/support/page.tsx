'use client';

// Trova staff only. It stands outside the company app: staff need no company, and the
// server answers 404 to anyone who is not a platform admin with MFA on.
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Denied, isDenied } from '../../../components/platform/common';
import { MoreRows, useMore } from '../../../components/paged';
import { Templates, type Template } from '../../../components/platform/templates';
import { Thread } from '../../../components/support/thread';
import { Alert, Empty, Loading } from '../../../components/ui';
import { api } from '../../../lib/api';
import { messageFor } from '../../../lib/errors';
import { formatDateTime } from '../../../lib/format';
import { CATEGORIES, STATUS, type Ticket, type TicketDetail } from '../../../lib/help/support';

type Row = Ticket & { companyId?: string; companyName: string; authorEmail: string };
const BASE = '/v1/platform/support/tickets';
const SIZE = 50;

export default function SupportDeskPage() {
  const [status, setStatus] = useState<string>('open');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [ticket, setTicket] = useState<(TicketDetail & Row) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);

  const fail = useCallback((err: unknown) => {
    if (isDenied(err)) setDenied(true);
    else setError(messageFor(err));
  }, []);

  const page = useCallback(
    (offset: number) => {
      const q = new URLSearchParams(status ? { status } : {});
      if (offset) q.set('offset', String(offset));
      return api<Row[]>(q.size ? `${BASE}?${q}` : BASE);
    },
    [status],
  );
  const list = useMore(rows, page, SIZE);
  const [templates, setTemplates] = useState<Template[]>([]);

  const load = useCallback(async () => {
    try {
      setRows(await page(0));
      setError(null);
    } catch (err) {
      fail(err);
    }
  }, [page, fail]);

  useEffect(() => {
    void load();
  }, [load]);

  async function show(id: string) {
    try {
      setTicket(await api<TicketDetail & Row>(`${BASE}/${id}`));
      setError(null);
    } catch (err) {
      fail(err);
    }
  }

  async function reply(body: string): Promise<string | null> {
    try {
      await api(`${BASE}/${ticket!.id}/messages`, { method: 'POST', body: { body } });
    } catch (err) {
      return messageFor(err);
    }
    await Promise.all([show(ticket!.id), load()]);
    return null;
  }

  async function close() {
    try {
      await api(`${BASE}/${ticket!.id}/close`, { method: 'POST' });
      await Promise.all([show(ticket!.id), load()]);
    } catch (err) {
      fail(err);
    }
  }

  if (denied) return <Denied />;
  return (
    <main className="t-page">
      <div className="t-ph">
        <div>
          <h1>الدعم الفني</h1>
          <p className="t-muted">تذاكر كل الشركات.</p>
        </div>
        <div className="t-row t-push">
          <label className="t-sr" htmlFor="desk-status">
            الحالة
          </label>
          <select
            id="desk-status"
            className="t-select"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="open">بانتظار الرد</option>
            <option value="answered">تم الرد</option>
            <option value="closed">مغلقة</option>
            <option value="">الكل</option>
          </select>
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      <section className="t-panel">
        {!rows ? (
          <Loading />
        ) : list.rows!.length === 0 ? (
          <Empty title="لا توجد تذاكر هنا" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>الموضوع</th>
                  <th>الشركة</th>
                  <th>النوع</th>
                  <th>الحالة</th>
                  <th>آخر رسالة</th>
                </tr>
              </thead>
              <tbody>
                {list.rows!.map((t) => (
                  <tr key={t.id}>
                    <td>
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm"
                        onClick={() => void show(t.id)}
                      >
                        {t.subject}
                      </button>
                    </td>
                    <td>
                      {t.companyId ? (
                        <Link href={`/platform/companies/${t.companyId}`}>{t.companyName}</Link>
                      ) : (
                        t.companyName
                      )}
                      <span className="t-sub" dir="ltr">
                        {t.authorEmail}
                      </span>
                    </td>
                    <td>{CATEGORIES[t.category]}</td>
                    <td>
                      <span className={`t-badge ${STATUS[t.status].badge}`}>
                        {STATUS[t.status].label}
                      </span>
                    </td>
                    <td>{formatDateTime(t.lastMessageAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <MoreRows list={list} />
      </section>
      {ticket ? (
        <>
          <h2>{ticket.subject}</h2>
          <Thread
            key={ticket.id}
            ticket={ticket}
            mine="support"
            templates={templates}
            onReply={reply}
            onClose={close}
          />
        </>
      ) : null}
      <Templates list={templates} onChange={setTemplates} />
    </main>
  );
}
