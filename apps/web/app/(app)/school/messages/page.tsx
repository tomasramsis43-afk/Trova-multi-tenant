'use client';

import Link from 'next/link';
import { useState } from 'react';
import { SCHOOL, type GroupRow, type Inbox } from '../../../../components/school/data';
import { useSave } from '../../../../components/school/dialogs';
import { MessageDialog } from '../../../../components/school/messages';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { Alert, Empty, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { SCHOOL_ERRORS } from '../../../../lib/messages/school';
import { can, canCompany } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

interface To {
  to: string;
  customerId?: string;
  groupId?: string;
}

/** What the school told families, and what guardians wrote. */
export default function MessagesPage() {
  const { access } = useSession();
  const manage = access.subscription.writable;
  // To every family is for who works on the whole company.
  const everyone = canCompany(access, 'school.students.manage');
  const seesFees = can(access, 'school.fees.view');
  const [group, setGroup] = useState('');
  const [to, setTo] = useState<To | null>(null);
  const data = useLoad(
    async () => ({
      inbox: await api<Inbox>(`${SCHOOL}/messages`),
      groups: await api<GroupRow[]>(`${SCHOOL}/groups`),
    }),
    '',
    SCHOOL_ERRORS,
  );
  const { busy, error, save } = useSave(() => data.reload());
  if (!data.data) return <Pending error={data.error} retry={data.reload} />;
  const { inbox, groups } = data.data;
  const chosen = groups.find((g) => g.id === group);

  return (
    <>
      <div className="t-ph">
        <h1>{tr('رسائل أولياء الأمور')}</h1>
        {inbox.unread ? (
          <span className="t-badge is-warn">{tr('غير مقروءة: {n}', { n: inbox.unread })}</span>
        ) : null}
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {manage ? (
        <section className="t-panel t-panel-b">
          <div className="t-row">
            <SelectField label={tr('إلى')} value={group} onChange={(e) => setGroup(e.target.value)}>
              <option value="">{everyone ? tr('جميع أولياء الأمور') : tr('اختر الفصل')}</option>
              {groups
                .filter((g) => g.isActive)
                .map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
            </SelectField>
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={!chosen && !everyone}
              onClick={() =>
                setTo(
                  chosen
                    ? { to: chosen.name, groupId: chosen.id }
                    : { to: tr('جميع أولياء الأمور') },
                )
              }
            >
              {tr('رسالة جديدة')}
            </button>
          </div>
        </section>
      ) : null}
      {inbox.messages.length === 0 ? (
        <Empty title={tr('لا توجد رسائل بعد')} icon="info" />
      ) : (
        <section className="t-panel t-panel-b">
          <ul>
            {inbox.messages.map((m) => (
              <li key={m.id}>
                <div className="t-row">
                  <strong>
                    {m.direction === 'in'
                      ? tr('من {name}', { name: m.guardian ?? '' })
                      : tr('إلى {name}', {
                          name: m.guardian ?? m.group ?? tr('جميع أولياء الأمور'),
                        })}
                  </strong>
                  <span className="t-num t-muted">{formatDate(m.at.slice(0, 10))}</span>
                  {m.direction === 'in' && !m.read ? (
                    <span className="t-badge is-warn">{tr('جديدة')}</span>
                  ) : null}
                  {m.customerId && seesFees ? (
                    <Link
                      className="t-btn t-btn-ghost t-btn-sm t-push"
                      href={`/school/guardians/${m.customerId}`}
                    >
                      {tr('ولي الأمر')}
                    </Link>
                  ) : null}
                  {m.direction === 'in' && manage ? (
                    <>
                      <button
                        type="button"
                        className="t-btn t-btn-secondary t-btn-sm"
                        onClick={() => setTo({ to: m.guardian ?? '', customerId: m.customerId! })}
                      >
                        {tr('رد')}
                      </button>
                      {!m.read ? (
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          disabled={busy}
                          onClick={() =>
                            void save(() =>
                              api(`${SCHOOL}/messages/${m.id}/read`, { method: 'POST' }),
                            )
                          }
                        >
                          {tr('تمت القراءة')}
                        </button>
                      ) : null}
                    </>
                  ) : null}
                </div>
                <p style={{ whiteSpace: 'pre-wrap' }}>{m.body}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
      {to ? <MessageDialog {...to} onClose={() => setTo(null)} onSent={data.reload} /> : null}
    </>
  );
}
