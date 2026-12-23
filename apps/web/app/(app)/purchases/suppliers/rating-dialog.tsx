'use client';

import { Pending, useLoad } from '../../../../components/purchases/common';
import type { Supplier } from '../../../../components/purchases/types';
import { Dialog } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { tr } from '../../../../lib/i18n';

interface Rating {
  since: string;
  delivery: { judged: number; onTime: number };
  returns: { invoices: number; percent: string | null } | null;
  price: { compared: number; cheapest: number };
}

const NONE = 'لا توجد بيانات كافية';

function share(part: number, whole: number, of: string): string {
  return whole
    ? tr('{value}٪ ({part} من {whole} {of})', {
        value: Math.round((part / whole) * 100),
        part,
        whole,
        of,
      })
    : tr(NONE);
}

/** FR-PUR-02: what the documents say about a supplier. Nothing here is typed in. */
export function RatingDialog({ supplier, onClose }: { supplier: Supplier; onClose: () => void }) {
  const { data, error, reload } = useLoad(
    () => api<Rating>(`/v1/purchases/suppliers/${supplier.id}/rating`),
    supplier.id,
  );
  return (
    <Dialog
      title={tr('تقييم {nameAr}', { nameAr: supplier.nameAr })}
      onClose={onClose}
      footer={
        <button type="button" className="t-btn t-btn-secondary" onClick={onClose}>
          {tr('إغلاق')}
        </button>
      }
    >
      {!data ? (
        <Pending error={error} retry={reload} />
      ) : (
        <>
          <p className="t-muted">
            {tr('محسوب من مستندات آخر سنة، منذ {since}.', { since: data.since })}
          </p>
          <dl className="t-facts">
            <div>
              <dt>{tr('الالتزام بموعد التسليم')}</dt>
              <dd>
                {share(
                  data.delivery.onTime,
                  data.delivery.judged,
                  tr('أمر شراء', undefined, 'count'),
                )}
              </dd>
            </div>
            {data.returns ? (
              <div>
                <dt>{tr('الجودة: المرتجع من المشتريات المفوترة')}</dt>
                <dd>
                  {data.returns.percent === null
                    ? tr(NONE)
                    : tr('{percent}٪', { percent: data.returns.percent })}
                </dd>
              </div>
            ) : null}
            <div>
              <dt>{tr('السعر: مرات كان الأرخص بين العروض')}</dt>
              <dd>
                {share(data.price.cheapest, data.price.compared, tr('طلب', undefined, 'count'))}
              </dd>
            </div>
          </dl>
        </>
      )}
    </Dialog>
  );
}
