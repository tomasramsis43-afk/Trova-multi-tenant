'use client';

import { useState } from 'react';
import { LEADS } from '../../../../components/crm/data';
import {
  ConfirmDialog,
  Messages,
  Segments,
  useAction,
  useLoad,
} from '../../../../components/sales/common';
import { SITE, telLink, waLink, type SiteMessage } from '../../../../components/site-admin/data';
import { Empty, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDateTime } from '../../../../lib/format';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { tr } from '../../../../lib/i18n';

const MESSAGES = `${SITE}/messages`;

export default function SiteMessagesPage() {
  const { access } = useSession();
  const mayLead = access.modules.includes('crm') && can(access, 'crm.leads.manage');
  const [done, setDone] = useState<'false' | 'true'>('false');
  const list = useLoad(
    () => api<SiteMessage[]>(`${MESSAGES}?done=${done}&limit=100`),
    `messages-${done}`,
  );
  const { busy, error, notice, run } = useAction();
  const [removing, setRemoving] = useState<SiteMessage | null>(null);

  async function act(fn: () => Promise<string | void>) {
    if (await run(fn)) setRemoving(null);
    list.reload();
  }
  const mark = (m: SiteMessage, isDone: boolean) =>
    api(`${MESSAGES}/${m.id}`, { method: 'PATCH', body: { isDone } });

  function toLead(m: SiteMessage) {
    void act(async () => {
      await api(LEADS, {
        method: 'POST',
        body: {
          title: `رسالة من الموقع: ${m.name}`.slice(0, 200), // i18n-ignore: stored data
          contactName: m.name.slice(0, 200),
          phone: m.phone,
          email: m.email,
          source: 'website',
          notes: m.body.slice(0, 4000),
        },
      });
      await mark(m, true);
      return tr('أُضيفت فرصة بيع وعُلّمت الرسالة كمنجزة.');
    });
  }

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('رسائل الزوار')}</h1>
          <p>{tr('ما أرسله الزوار من نموذج «تواصل معنا» في موقعك.')}</p>
        </div>
      </div>
      <div>
        <Segments
          label={tr('الرسائل')}
          value={done}
          onChange={setDone}
          options={[
            ['false', tr('جديدة')],
            ['true', tr('منجزة')],
          ]}
        />
      </div>
      <Messages error={list.error ?? error} notice={notice} />
      {!list.data ? (
        list.error ? null : (
          <Loading />
        )
      ) : (
        <section className="t-panel">
          {list.data.length ? (
            <ul className="t-list">
              {list.data.map((m) => (
                <li
                  key={m.id}
                  className="t-list-row web-row"
                  aria-label={tr('رسالة من {name}', { name: m.name })}
                >
                  <div className="web-main">
                    <b>{m.name}</b>{' '}
                    <span className="t-muted t-num">{formatDateTime(m.createdAt)}</span>
                    <p className="web-pre">{m.body}</p>
                    <p className="t-muted web-url">
                      {[m.phone, m.email].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                  <div className="t-row">
                    {m.phone ? (
                      <>
                        <a className="t-btn t-btn-secondary t-btn-sm" href={telLink(m.phone)}>
                          {tr('اتصال')}
                        </a>
                        <a
                          className="t-btn t-btn-secondary t-btn-sm"
                          href={waLink(m.phone, access.company.countryCode)}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {tr('واتساب')}
                        </a>
                      </>
                    ) : null}
                    {m.email ? (
                      <a
                        className="t-btn t-btn-secondary t-btn-sm"
                        // A visitor typed this: nothing in it may add mail headers to the link.
                        href={`mailto:${m.email.split('@').map(encodeURIComponent).join('@')}`}
                      >
                        {tr('بريد')}
                      </a>
                    ) : null}
                    {mayLead && !m.isDone ? (
                      <button
                        type="button"
                        className="t-btn t-btn-secondary t-btn-sm"
                        disabled={busy}
                        onClick={() => toLead(m)}
                      >
                        {tr('إضافة كفرصة بيع')}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="t-btn t-btn-ghost t-btn-sm"
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          await mark(m, !m.isDone);
                        })
                      }
                    >
                      {m.isDone ? tr('إعادة إلى الجديدة') : tr('تمّت')}
                    </button>
                    <button
                      type="button"
                      className="t-btn t-btn-danger-quiet t-btn-sm"
                      onClick={() => setRemoving(m)}
                    >
                      {tr('حذف')}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <Empty
              title={done === 'true' ? tr('لا توجد رسائل منجزة') : tr('لا توجد رسائل جديدة')}
            />
          )}
        </section>
      )}
      {removing ? (
        <ConfirmDialog
          title={tr('حذف الرسالة')}
          confirm={tr('حذف الرسالة')}
          danger
          busy={busy}
          onClose={() => setRemoving(null)}
          onConfirm={() =>
            void act(async () => {
              await api(`${MESSAGES}/${removing.id}`, { method: 'DELETE' });
              return tr('حُذفت الرسالة.');
            })
          }
        >
          {tr('ستُحذف رسالة {name} نهائيًا.', { name: removing.name })}
        </ConfirmDialog>
      ) : null}
    </>
  );
}
