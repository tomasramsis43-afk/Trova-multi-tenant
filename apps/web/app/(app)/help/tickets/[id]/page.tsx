'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Thread } from '../../../../../components/support/thread';
import { Alert, Loading } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { messageFor } from '../../../../../lib/errors';
import { CATEGORIES, STATUS, type TicketDetail } from '../../../../../lib/help/support';
import { useSession } from '../../../../../lib/session';
import { tr } from '../../../../../lib/i18n';

export default function TicketPage() {
  const { access } = useSession();
  const { id } = useParams<{ id: string }>();
  const [ticket, setTicket] = useState<TicketDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setTicket(await api<TicketDetail>(`/v1/support/tickets/${id}`));
      setError(null);
    } catch (err) {
      setError(messageFor(err));
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load, access.companyId]);

  async function reply(body: string): Promise<string | null> {
    try {
      await api(`/v1/support/tickets/${id}/messages`, { method: 'POST', body: { body } });
    } catch (err) {
      return messageFor(err);
    }
    await load();
    return null;
  }

  async function close() {
    try {
      await api(`/v1/support/tickets/${id}/close`, { method: 'POST' });
      await load();
    } catch (err) {
      setError(messageFor(err));
    }
  }

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{ticket?.subject ?? tr('تذكرة دعم')}</h1>
          {ticket ? (
            <p className="t-muted">
              {tr(CATEGORIES[ticket.category] ?? ticket.category)}{' '}
              <span className={`t-badge ${STATUS[ticket.status].badge}`}>
                {tr(STATUS[ticket.status].label)}
              </span>
            </p>
          ) : null}
        </div>
        <div className="t-row t-push">
          <Link className="t-btn t-btn-ghost" href="/help/tickets">
            {tr('كل التذاكر')}
          </Link>
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {ticket ? (
        <Thread ticket={ticket} mine="company" onReply={reply} onClose={close} />
      ) : error ? null : (
        <Loading />
      )}
    </>
  );
}
