'use client';

import { api } from '../../lib/api';
import { formatAmount, formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { PHARMACY_ERRORS } from '../../lib/messages/pharmacy';
import { Pending } from '../purchases/common';
import { useLoad } from '../purchases/common';
import { Dialog, Empty } from '../ui';
import { describeDrug, PHARM, shortQty, type Drug } from './data';

export function Alternatives({ drug, onClose }: { drug: Drug; onClose: () => void }) {
  const rows = useLoad(
    () => api<Drug[]>(`${PHARM}/drugs/${drug.itemId}/alternatives`),
    drug.itemId,
    PHARMACY_ERRORS,
  );
  return (
    <Dialog
      wide
      title={tr('بدائل {name}', { name: drug.name })}
      onClose={onClose}
      footer={
        <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
          {tr('إغلاق')}
        </button>
      }
    >
      {!rows.data ? (
        <Pending error={rows.error} retry={rows.reload} />
      ) : rows.data.length ? (
        <div className="t-tablewrap">
          <table className="t-table t-cardlist">
            <thead>
              <tr>
                <th>{tr('الدواء')}</th>
                <th>{tr('السعر')}</th>
                <th>{tr('المتوفر')}</th>
                <th>{tr('أقرب صلاحية')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.data.map((r) => (
                <tr key={r.itemId}>
                  <td data-label={tr('الدواء')} className="c-title">
                    {r.name}
                    <small className="t-muted"> {describeDrug(r)}</small>
                    {r.sameStrengthAndForm ? null : (
                      <span className="t-badge is-warn">{tr('تركيز أو شكل مختلف')}</span>
                    )}
                  </td>
                  <td data-label={tr('السعر')} className="t-num">
                    {r.salePrice ? formatAmount(r.salePrice) : '—'}
                  </td>
                  <td data-label={tr('المتوفر')} className="t-num">
                    {shortQty(r.qty)}
                  </td>
                  <td data-label={tr('أقرب صلاحية')} className="t-num">
                    {r.nextExpiry ? (
                      <span
                        className={
                          r.nextExpiry < new Intl.DateTimeFormat('en-CA').format(new Date())
                            ? 't-badge is-bad'
                            : ''
                        }
                      >
                        {formatDate(r.nextExpiry)}
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty title={tr('لا يوجد بديل بالمادة الفعالة نفسها')} icon="info" />
      )}
    </Dialog>
  );
}
