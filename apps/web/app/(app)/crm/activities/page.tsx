'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  ACTIVITIES,
  ACTIVITY,
  dueText,
  useOwners,
  type FollowUp,
} from '../../../../components/crm/data';
import { Messages, Segments, useAction, useLoad } from '../../../../components/sales/common';
import { Empty, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { tr } from '../../../../lib/i18n';

type Whose = 'mine' | 'all';

export default function FollowUpsPage() {
  const { access } = useSession();
  const manage = can(access, 'crm.leads.manage');
  const { ownerName } = useOwners();
  const [whose, setWhose] = useState<Whose>('mine');
  const list = useLoad(
    async () => ({
      whose,
      rows: await api<FollowUp[]>(`${ACTIVITIES}?mine=${whose === 'mine'}`),
    }),
    whose,
  );
  const rows = list.data?.whose === whose ? list.data.rows : null;
  const { busy, error, notice, run } = useAction();

  async function done(a: FollowUp) {
    await run(async () => {
      await api(`${ACTIVITIES}/${a.id}`, { method: 'PATCH', body: { done: true } });
      return tr('تمت: {summary}', { summary: a.summary });
    });
    list.reload();
  }

  return (
    <>
      <div className="t-ph">
        <h1>{tr('المتابعات')}</h1>
        <div className="t-row t-push">
          <Link href="/crm" className="t-btn t-btn-secondary">
            {tr('العملاء المحتملون')}
          </Link>
        </div>
      </div>
      <Messages error={list.error ?? error} notice={notice} />
      <section className="t-panel">
        <div className="t-panel-h">
          <Segments<Whose>
            label={tr('لمن')}
            value={whose}
            onChange={setWhose}
            options={[
              ['mine', tr('متابعاتي')],
              ['all', tr('كل الفريق')],
            ]}
          />
        </div>
        {!rows ? (
          list.error ? null : (
            <Loading />
          )
        ) : rows.length === 0 ? (
          <Empty title={tr('لا توجد متابعات مطلوبة')}>
            {tr('أضف متابعة من صفحة الفرصة نفسها.')}
          </Empty>
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الموعد')}</th>
                  <th>{tr('المطلوب', undefined, 'need')}</th>
                  <th>{tr('الفرصة')}</th>
                  <th>{tr('الجوال')}</th>
                  {whose === 'all' ? <th>{tr('المسؤول')}</th> : null}
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((a) => {
                  const due = dueText(a.dueDate);
                  return (
                    <tr key={a.id}>
                      <td>
                        <span className={`t-badge ${due.tone}`} title={formatDate(a.dueDate)}>
                          {due.text}
                        </span>
                      </td>
                      <td>
                        {tr(ACTIVITY[a.kind].text)}: {a.summary}
                      </td>
                      <td>
                        <Link href={`/crm/${a.lead.id}`}>{a.lead.title}</Link>
                        {a.lead.contactName ? (
                          <span className="t-sub">{a.lead.contactName}</span>
                        ) : null}
                      </td>
                      <td className="t-num">{a.lead.phone ?? ''}</td>
                      {whose === 'all' ? <td>{ownerName(a.lead.ownerId)}</td> : null}
                      <td>
                        {manage ? (
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            disabled={busy}
                            aria-label={tr('تمت: {summary}', { summary: a.summary })}
                            onClick={() => void done(a)}
                          >
                            {tr('تمت')}
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
