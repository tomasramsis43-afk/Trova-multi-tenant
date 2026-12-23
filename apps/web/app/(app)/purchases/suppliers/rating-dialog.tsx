'use client';

import { Pending, useLoad } from '../../../../components/purchases/common';
import type { Supplier } from '../../../../components/purchases/types';
import { Dialog, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';

interface Rating {
  since: string;
  delivery: { judged: number; onTime: number };
  returns: { invoices: number; percent: string | null };
  price: { compared: number; cheapest: number };
}

const NONE = 'لا توجد بيانات كافية';

function share(part: number, whole: number, of: string): string {
  return whole ? `${Math.round((part / whole) * 100)}٪ (${part} من ${whole} ${of})` : NONE;
}

/** FR-PUR-02: what the documents say about a supplier. Nothing here is typed in. */
export function RatingDialog({ supplier, onClose }: { supplier: Supplier; onClose: () => void }) {
  const { data, error, reload } = useLoad(
    () => api<Rating>(`/v1/purchases/suppliers/${supplier.id}/rating`),
    supplier.id,
  );
  return (
    <Dialog
      title={`تقييم ${supplier.nameAr}`}
      onClose={onClose}
      footer={
        <button type="button" className="t-btn t-btn-secondary" onClick={onClose}>
          إغلاق
        </button>
      }
    >
      {!data ? (
        error ? (
          <Pending error={error} retry={reload} />
        ) : (
          <Loading />
        )
      ) : (
        <>
          <p className="t-muted">محسوب من مستندات آخر سنة، منذ {data.since}.</p>
          <dl>
            <dt>الالتزام بموعد التسليم</dt>
            <dd>{share(data.delivery.onTime, data.delivery.judged, 'أمر شراء')}</dd>
            <dt>الجودة: نسبة المرتجع من المشتريات</dt>
            <dd>{data.returns.percent === null ? NONE : `${data.returns.percent}٪`}</dd>
            <dt>السعر: مرات كان الأرخص بين العروض</dt>
            <dd>{share(data.price.cheapest, data.price.compared, 'طلب')}</dd>
          </dl>
        </>
      )}
    </Dialog>
  );
}
