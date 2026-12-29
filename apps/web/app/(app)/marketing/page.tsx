'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { CampaignDialog } from '../../../components/marketing/campaign-dialog';
import {
  audienceText,
  CHANNEL_NAME,
  MKT,
  STATUS,
  type CampaignList,
} from '../../../components/marketing/data';
import { Pending, useLoad } from '../../../components/purchases/common';
import { Alert, Empty } from '../../../components/ui';
import { api } from '../../../lib/api';
import { MARKETING_ERRORS } from '../../../lib/messages/marketing';
import { useSession } from '../../../lib/session';
import { tr } from '../../../lib/i18n';

export default function MarketingPage() {
  const router = useRouter();
  const { access } = useSession();
  const manage = access.permissions.includes('marketing.campaigns.manage');
  const list = useLoad(() => api<CampaignList>(`${MKT}/campaigns`), '', MARKETING_ERRORS);
  const [adding, setAdding] = useState(false);

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('الحملات التسويقية')}</h1>
          <p className="t-muted">{tr('رسائل لعملائك بالبريد أو واتساب.')}</p>
        </div>
        <div className="t-row t-push">
          {manage ? (
            <>
              <Link className="t-btn t-btn-secondary" href="/marketing/optouts">
                {tr('قائمة إلغاء الاشتراك')}
              </Link>
              <button type="button" className="t-btn t-btn-primary" onClick={() => setAdding(true)}>
                {tr('حملة جديدة')}
              </button>
            </>
          ) : null}
        </div>
      </div>
      {list.error && list.data ? <Alert tone="bad" title={list.error} /> : null}
      {!list.data ? (
        <Pending error={list.error} retry={list.reload} />
      ) : (
        <>
          <p className="t-muted">
            {tr('البريد المتبقي اليوم: {left} من {limit}. ما يزيد يُرسل في اليوم التالي.', {
              left: list.data.email.left,
              limit: list.data.email.limit,
            })}
          </p>
          <section className="t-panel">
            {list.data.campaigns.length ? (
              <div className="t-tablewrap">
                <table className="t-table">
                  <thead>
                    <tr>
                      <th>{tr('الحملة')}</th>
                      <th>{tr('القناة')}</th>
                      <th>{tr('الجمهور')}</th>
                      <th>{tr('الحالة')}</th>
                      <th>{tr('أُرسلت')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.data.campaigns.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <Link href={`/marketing/${c.id}`}>{c.name}</Link>
                        </td>
                        <td>{tr(CHANNEL_NAME[c.channel])}</td>
                        <td>{audienceText(c.audience)}</td>
                        <td>
                          <span className={`t-badge ${STATUS[c.status].tone}`}>
                            {tr(STATUS[c.status].text)}
                          </span>
                        </td>
                        <td>{c.counts.sent}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty title={tr('لا توجد حملات بعد')} icon="info">
                {manage ? tr('أنشئ حملة، واختر الجمهور، ثم أرسلها أو حدد لها موعدًا.') : null}
              </Empty>
            )}
          </section>
        </>
      )}
      {adding ? (
        <CampaignDialog
          onClose={() => setAdding(false)}
          onSaved={(id) => router.push(`/marketing/${id}`)}
        />
      ) : null}
    </>
  );
}
