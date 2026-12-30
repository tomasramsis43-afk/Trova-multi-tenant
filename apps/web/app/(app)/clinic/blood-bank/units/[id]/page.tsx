'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { AskDialog } from '../../../../../../components/clinic/ask-dialog';
import {
  COMPONENT,
  groupName,
  SCREENING,
  SCREENS,
  UNIT_STATUS,
  type UnitFile,
} from '../../../../../../components/clinic/blood-data';
import { ScreeningDialog } from '../../../../../../components/clinic/blood-dialogs';
import { UnitLabel } from '../../../../../../components/clinic/blood-paper';
import { CLN, useClinicAccess } from '../../../../../../components/clinic/data';
import { Pending, StatusBadge, useLoad } from '../../../../../../components/purchases/common';
import { Alert } from '../../../../../../components/ui';
import { api } from '../../../../../../lib/api';
import { formatDate, formatDateTime } from '../../../../../../lib/format';
import { tr } from '../../../../../../lib/i18n';
import { CLINIC_ERRORS } from '../../../../../../lib/messages/clinic';

/** One unit: screening, label, discard and where it went. */
export default function UnitPage() {
  const { id } = useParams<{ id: string }>();
  const { writable } = useClinicAccess();
  const file = useLoad(() => api<UnitFile>(`${CLN}/blood/units/${id}`), id, CLINIC_ERRORS);
  const [dialog, setDialog] = useState<'screening' | 'discard' | null>(null);
  const u = file.data;
  if (!u) return <Pending error={file.error} retry={file.reload} />;
  const done = () => {
    setDialog(null);
    file.reload();
  };
  const facts: [string, string | null][] = [
    [tr('المكوّن'), tr(COMPONENT[u.component])],
    [tr('الفصيلة'), groupName(u)],
    [tr('الحجم (مل)'), String(u.volumeMl)],
    [tr('تاريخ السحب'), formatDate(u.collectedOn)],
    [tr('تاريخ انتهاء الصلاحية'), formatDate(u.expiresOn)],
    [tr('مكان الحفظ'), u.place],
    [tr('المصدر'), u.sourceName],
    [tr('سبب الإتلاف'), u.discardReason],
    [tr('أتلفها'), u.discardedBy],
  ];
  return (
    <>
      <div className="t-ph">
        <h1>
          {tr('وحدة دم')} <bdi dir="ltr">{u.unitNo}</bdi>
        </h1>
        <Link className="t-btn t-btn-ghost t-push" href="/clinic/blood-bank">
          {tr('رجوع')}
        </Link>
      </div>
      {u.screening === 'positive' ? (
        <Alert tone="bad" title={tr('فحص إيجابي: لا تُصرف، وتُتلف.')} />
      ) : u.barred ? (
        <Alert tone="bad" title={tr('فحص إيجابي لدى المتبرع: لا تُصرف، وتُتلف.')} />
      ) : u.expired && u.status === 'stock' ? (
        <Alert tone="bad" title={tr('منتهية الصلاحية: لا تُصرف، وتُتلف.')} />
      ) : null}
      <div style={{ display: 'grid', gap: 16 }}>
        <section className="t-panel">
          <div className="t-panel-h">
            <StatusBadge status={u.status} of={UNIT_STATUS} />
            <StatusBadge status={u.screening} of={SCREENING} />
          </div>
          <div className="t-panel-b" style={{ display: 'grid', gap: 8 }}>
            {facts
              .filter(([, v]) => v)
              .map(([k, v]) => (
                <div key={k}>
                  <b>{k}:</b> <bdi>{v}</bdi>
                </div>
              ))}
            {u.donor ? (
              <div>
                <b>{tr('المتبرع')}:</b>{' '}
                <Link href={`/clinic/blood-bank/donors/${u.donor.id}`}>
                  <bdi>{u.donor.name}</bdi> · <bdi dir="ltr">{u.donor.number}</bdi>
                </Link>
              </div>
            ) : null}
            {u.screenedAt ? (
              <div>
                <b>{tr('سجّل الفحص')}:</b> <bdi>{u.screenedBy}</bdi> ·{' '}
                <bdi dir="ltr">{formatDateTime(u.screenedAt)}</bdi>
                {Object.entries(SCREENS).map(([k, label]) => (
                  <div key={k}>
                    {tr(label)}: {u.results[k as keyof typeof SCREENS] ? tr('إيجابي') : tr('سلبي')}
                  </div>
                ))}
              </div>
            ) : null}
            <div className="t-row" style={{ flexWrap: 'wrap', gap: 8 }}>
              {writable && u.screening !== 'positive' ? (
                u.screening === 'pending' ? (
                  u.status === 'stock' ? (
                    <button
                      type="button"
                      className="t-btn t-btn-primary"
                      onClick={() => setDialog('screening')}
                    >
                      {tr('تسجيل نتيجة الفحص')}
                    </button>
                  ) : null
                ) : (
                  <button
                    type="button"
                    className="t-btn t-btn-ghost"
                    onClick={() => setDialog('screening')}
                  >
                    {tr('تسجيل فحص إيجابي لاحق')}
                  </button>
                )
              ) : null}
              {writable && u.status === 'stock' ? (
                <button
                  type="button"
                  className="t-btn t-btn-ghost"
                  onClick={() => setDialog('discard')}
                >
                  {tr('إتلاف الوحدة')}
                </button>
              ) : null}
              <button type="button" className="t-btn t-btn-ghost" onClick={() => window.print()}>
                {tr('طباعة ملصق الوحدة')}
              </button>
            </div>
          </div>
        </section>
        {u.recipients?.length ? (
          <section className="t-panel" aria-labelledby="h-recipients">
            <div className="t-panel-h">
              <h2 id="h-recipients">{tr('من وصلتهم وحدات هذا المتبرع')}</h2>
            </div>
            <ul className="t-rows">
              {u.recipients.map((h) => (
                <li key={`${h.requestId}:${h.unitNo}`} style={{ flexWrap: 'wrap' }}>
                  <span className="t-grow">
                    <Link href={`/clinic/blood-bank/requests/${h.requestId}`}>
                      <bdi dir="ltr">{h.unitNo}</bdi> · <bdi>{h.patient}</bdi> ·{' '}
                      <bdi dir="ltr">{h.fileNo}</bdi>
                    </Link>
                  </span>
                  <span className="t-badge is-bad">
                    {h.state === 'running'
                      ? tr('النقل جارٍ: أوقفه الآن')
                      : h.state === 'issued'
                        ? tr('صُرفت ولم تُنقل')
                        : tr('نُقلت')}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {u.history.length ? (
          <section className="t-panel" aria-labelledby="h-history">
            <div className="t-panel-h">
              <h2 id="h-history">{tr('مسار الوحدة')}</h2>
            </div>
            <ul className="t-rows">
              {u.history.map((h, i) => (
                <li key={i}>
                  <span className="t-grow">
                    <Link href={`/clinic/blood-bank/requests/${h.requestId}`}>
                      <bdi dir="ltr">{h.request}</bdi> · <bdi>{h.patient}</bdi> ·{' '}
                      <bdi dir="ltr">{h.fileNo}</bdi>
                    </Link>
                    <small>
                      {h.compatible === false ? tr('غير متوافقة') : null}
                      {h.issuedAt ? `${tr('صُرفت')} ${formatDateTime(h.issuedAt)}` : ''}
                      {h.returnedAt ? ` · ${tr('أُعيدت')}` : ''}
                      {h.startedAt ? ` · ${tr('نُقلت')} ${formatDateTime(h.startedAt)}` : ''}
                      {h.reaction ? ` · ${tr('بلاغ تفاعل')}` : ''}
                    </small>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
      <UnitLabel unit={u} />
      {dialog === 'screening' ? (
        <ScreeningDialog unitId={id} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
      {dialog === 'discard' ? (
        <AskDialog
          title={tr('إتلاف الوحدة')}
          path={`${CLN}/blood/units/${id}/discard`}
          asks={[{ key: 'reason', label: tr('سبب الإتلاف'), type: 'long' }]}
          onClose={() => setDialog(null)}
          onDone={done}
        />
      ) : null}
    </>
  );
}
