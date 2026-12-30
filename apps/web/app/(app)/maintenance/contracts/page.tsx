'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ContractDialog } from '../../../../components/maintenance/contract-dialog';
import {
  CONTRACT_STATE,
  MNT,
  useMntAccess,
  type ContractOptions,
  type ContractRow,
} from '../../../../components/maintenance/data';
import { money, Pending, StatusBadge, useLoad } from '../../../../components/purchases/common';
import { Alert, Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { MAINTENANCE_ERRORS } from '../../../../lib/messages/maintenance';

export default function MaintenanceContractsPage() {
  const router = useRouter();
  const { may, access } = useMntAccess();
  const manage = may('orders.manage') && access.subscription.writable;
  const list = useLoad(() => api<ContractRow[]>(`${MNT}/contracts`), '', MAINTENANCE_ERRORS);
  const options = useLoad(
    () => (manage ? api<ContractOptions>(`${MNT}/contracts/options`) : Promise.resolve(null)),
    String(manage),
    MAINTENANCE_ERRORS,
  );
  const [adding, setAdding] = useState(false);
  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('عقود الصيانة')}</h1>
          <p className="t-muted">{tr('زيارات مجدولة لأجهزة العميل، وقيمة تُسدد على أقساط.')}</p>
        </div>
        {manage && options.data ? (
          <div className="t-row t-push">
            <button type="button" className="t-btn t-btn-primary" onClick={() => setAdding(true)}>
              {tr('عقد صيانة جديد')}
            </button>
          </div>
        ) : null}
      </div>
      {list.error && list.data ? <Alert tone="bad" title={list.error} /> : null}
      {!list.data ? (
        <Pending error={list.error} retry={list.reload} />
      ) : (
        <section className="t-panel">
          {list.data.length ? (
            <ul className="t-list">
              {list.data.map((c) => (
                <li key={c.id}>
                  <Link href={`/maintenance/contracts/${c.id}`} className="t-list-row mnt-row">
                    <span className="mnt-main">
                      <b>{c.title}</b>
                      <span className="t-muted" style={{ display: 'block' }}>
                        {c.customer} · <span className="t-num">{c.number}</span> · {tr('حتى')}{' '}
                        <span className="t-num">{formatDate(c.endDate)}</span>
                      </span>
                    </span>
                    <span className="t-row mnt-side">
                      {c.overdue ? (
                        <span className="t-badge is-bad">
                          {tr('أقساط مستحقة: {n}', { n: c.overdue })}
                        </span>
                      ) : null}
                      <span className="t-num">{money(c.amount, access.company.baseCurrency)}</span>
                      <StatusBadge status={c.state} of={CONTRACT_STATE} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title={tr('لا توجد عقود صيانة بعد')} icon="info">
              {manage
                ? tr('سجّل أجهزة العميل من «المعدات» ثم أنشئ عقده، فتصدر زياراته في مواعيدها.')
                : null}
            </Empty>
          )}
        </section>
      )}
      {adding && options.data ? (
        <ContractDialog
          options={options.data}
          onClose={() => setAdding(false)}
          onSaved={(id) => router.push(`/maintenance/contracts/${id}`)}
        />
      ) : null}
    </>
  );
}
