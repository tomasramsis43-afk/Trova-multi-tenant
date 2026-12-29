'use client';

import { add } from '@trova/money';
import Link from 'next/link';
import { useState } from 'react';
import { PHARM, shortQty, type ExpiryRow } from '../../../../components/pharmacy/data';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatAmount, formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { PHARMACY_ERRORS } from '../../../../lib/messages/pharmacy';
import { canCompany } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

const WINDOWS = [0, 30, 90, 180];

export default function ExpiryPage() {
  const { access } = useSession();
  const adjust = canCompany(access, 'inventory.adjustments.create') && access.subscription.writable;
  const [days, setDays] = useState(90);
  const list = useLoad(
    () => api<ExpiryRow[]>(`${PHARM}/expiry?days=${days}`),
    String(days),
    PHARMACY_ERRORS,
  );
  const expired = list.data?.filter((r) => r.daysLeft < 0) ?? [];

  return (
    <>
      <div className="t-ph">
        <h1>{tr('الصلاحية')}</h1>
        <div className="t-row t-push">
          <Link href="/pharmacy" className="t-btn t-btn-ghost">
            {tr('الأدوية')}
          </Link>
          {adjust ? (
            <Link href="/inventory/adjustments/new" className="t-btn t-btn-secondary">
              {tr('إتلاف الأصناف المنتهية (تسوية مخزون)')}
            </Link>
          ) : null}
        </div>
      </div>
      <div className="t-row" role="group" aria-label={tr('المدة')}>
        {WINDOWS.map((d) => (
          <button
            type="button"
            key={d}
            className={`t-btn t-btn-sm ${days === d ? 't-btn-secondary' : 't-btn-ghost'}`}
            aria-pressed={days === d}
            onClick={() => setDays(d)}
          >
            {d === 0 ? tr('المنتهي') : tr('خلال {n} يوم', { n: d })}
          </button>
        ))}
      </div>
      {!list.data ? (
        <Pending error={list.error} retry={list.reload} />
      ) : (
        <section className="t-panel">
          {expired.length ? (
            <p>
              {tr('المنتهي: {n} تشغيلة بتكلفة {cost}', {
                n: expired.length,
                cost: formatAmount(add('0', ...expired.map((r) => r.cost))),
              })}
            </p>
          ) : null}
          {list.data.length ? (
            <div className="t-tablewrap">
              <table className="t-table t-cardlist">
                <thead>
                  <tr>
                    <th>{tr('الصنف')}</th>
                    <th>{tr('التشغيلة')}</th>
                    <th>{tr('المستودع')}</th>
                    <th>{tr('الكمية')}</th>
                    <th>{tr('الصلاحية')}</th>
                    <th>{tr('التكلفة')}</th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.map((r) => (
                    <tr key={`${r.itemId} ${r.warehouse} ${r.lotCode}`}>
                      <td data-label={tr('الصنف')} className="c-title">
                        {r.name}
                      </td>
                      <td data-label={tr('التشغيلة')} dir="ltr">
                        {r.lotCode}
                      </td>
                      <td data-label={tr('المستودع')}>{r.warehouse}</td>
                      <td data-label={tr('الكمية')} className="t-num">
                        {shortQty(r.qty)}
                      </td>
                      <td data-label={tr('الصلاحية')}>
                        <span className="t-num">{formatDate(r.expiryDate)}</span>{' '}
                        <span className={`t-badge ${r.daysLeft < 0 ? 'is-bad' : 'is-warn'}`}>
                          {r.daysLeft < 0 ? tr('منتهي') : tr('بعد {n} يوم', { n: r.daysLeft })}
                        </span>
                      </td>
                      <td data-label={tr('التكلفة')} className="t-num">
                        {formatAmount(r.cost)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title={tr('لا توجد تشغيلات منتهية أو توشك على الانتهاء')} />
          )}
        </section>
      )}
    </>
  );
}
