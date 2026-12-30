'use client';

import { formatDateTime } from '../../lib/format';
import { PrintPortal } from '../print/print-portal';
import { useSeller } from '../print/a4-document';
import { GENDER } from './data';
import type { Referral } from './referrals';

const URGENCY = { routine: 'عادية', urgent: 'عاجلة', emergency: 'طارئة' } as const;

/** The letter to an outside facility, on A4, in Arabic whatever the screen's language. */
export function ReferralPaper({ referral: r }: { referral: Referral }) {
  const seller = useSeller();
  return (
    <PrintPortal page="size: A4; margin: 12mm;">
      <div className="a4">
        <p>{seller.tradeName ?? seller.legalName}</p>
        <h1>{r.kind === 'transfer' ? 'خطاب تحويل مريض' : 'طلب استشارة'}</h1>
        {r.status === 'cancelled' ? <div className="a4-warn">ملغى</div> : null}
        <p>
          إلى: <bdi>{r.to}</bdi>
        </p>
        <p>
          من: <bdi>{r.from}</bdi> · <bdi dir="ltr">{formatDateTime(r.sentAt)}</bdi> · درجة
          الاستعجال: {URGENCY[r.urgency]}
        </p>
        <p>
          المريض: <bdi>{r.patient.name}</bdi> · رقم الملف: <bdi dir="ltr">{r.patient.fileNo}</bdi>
          {r.patient.gender ? ` · ${GENDER[r.patient.gender]}` : ''}
          {r.patient.age === null ? null : (
            <>
              {' · '}العمر: <bdi dir="ltr">{r.patient.age}</bdi>
            </>
          )}
        </p>
        <h2>سبب التحويل</h2>
        <div style={{ whiteSpace: 'pre-wrap' }}>{r.reason}</div>
        {r.summary ? (
          <>
            <h2>الملخص السريري</h2>
            <div style={{ whiteSpace: 'pre-wrap' }}>{r.summary}</div>
          </>
        ) : null}
        <p style={{ marginTop: '14mm' }}>توقيع الطبيب: .................... ختم المنشأة:</p>
        <div className="a4-memo">وثيقة طبية سرية: لا يطلع عليها إلا المريض ومن يأذن له.</div>
      </div>
    </PrintPortal>
  );
}
