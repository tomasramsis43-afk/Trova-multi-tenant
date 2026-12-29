'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ESTIMATES, type EstimateRow } from '../../../../components/projects/estimate-data';
import { EstimateDialog } from '../../../../components/projects/estimate-dialog';
import { estimateState } from '../../../../components/projects/estimate-state';
import { Messages, useLoad, useMoney } from '../../../../components/sales/common';
import { Empty, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

/** Estimates priced before a contract. */
export default function EstimatesPage() {
  const { access } = useSession();
  const { money } = useMoney();
  const router = useRouter();
  const list = useLoad(() => api<EstimateRow[]>(ESTIMATES), 'estimates');
  const [adding, setAdding] = useState(false);
  const manage = can(access, 'projects.projects.manage');

  const link = (e: EstimateRow) => (
    <Link href={`/projects/estimates/${e.id}`}>
      {e.number}. {e.title}
    </Link>
  );
  const badge = (e: EstimateRow) => {
    const s = estimateState(e.status);
    return <span className={`t-badge ${s.tone}`}>{s.text}</span>;
  };

  return (
    <>
      <div className="t-ph">
        <h1>{tr('المقايسات')}</h1>
        {manage ? (
          <button
            type="button"
            className="t-btn t-btn-primary t-push"
            onClick={() => setAdding(true)}
          >
            {tr('مقايسة جديدة')}
          </button>
        ) : null}
      </div>
      <Messages error={list.error} />
      {!list.data ? (
        list.error ? null : (
          <Loading />
        )
      ) : list.data.length === 0 ? (
        <Empty title={tr('لا توجد مقايسات بعد')} icon="info">
          {tr('سعّر بنود الأعمال للعميل، وعند موافقته حوّلها إلى مشروع بعقده.')}
        </Empty>
      ) : (
        <section className="t-panel">
          <ul className="t-cards t-phone-list">
            {list.data.map((e) => (
              <li key={e.id}>
                <span className="t-row">
                  <b>{link(e)}</b>
                  <span className="t-num">{money(e.price)}</span>
                </span>
                <span className="t-muted">{e.customerName}</span>
                <span className="t-row">
                  <span className="t-num">{formatDate(e.date)}</span>
                  {badge(e)}
                </span>
              </li>
            ))}
          </ul>
          <div className="t-tablewrap t-desk-table">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('المقايسة')}</th>
                  <th>{tr('العميل')}</th>
                  <th>{tr('التاريخ')}</th>
                  <th className="n">{tr('التكلفة التقديرية')}</th>
                  <th className="n">{tr('قيمة العرض')}</th>
                  <th>{tr('الحالة')}</th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((e) => (
                  <tr key={e.id}>
                    <td>{link(e)}</td>
                    <td>{e.customerName}</td>
                    <td className="t-num">{formatDate(e.date)}</td>
                    <td className="n t-num">{money(e.cost)}</td>
                    <td className="n t-num">{money(e.price)}</td>
                    <td>{badge(e)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {adding ? (
        <EstimateDialog
          onClose={() => setAdding(false)}
          onSaved={(id) => router.push(`/projects/estimates/${id}`)}
        />
      ) : null}
    </>
  );
}
