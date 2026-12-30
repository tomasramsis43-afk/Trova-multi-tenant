'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useState } from 'react';
import { CLN, useClinicAccess } from '../../../../components/clinic/data';
import {
  DOSE_STATE,
  type DueChildren,
  type Vaccine,
  doseAgeText,
} from '../../../../components/clinic/immunization-data';
import { vaccineMessage } from '../../../../components/clinic/vaccine-message';
import { Pending, StatusBadge, useLoad } from '../../../../components/purchases/common';
import { Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { whatsappLink, whatsappNumber } from '../../../../lib/invoices';
import { CLINIC_ERRORS } from '../../../../lib/messages/clinic';
import { useSession } from '../../../../lib/session';

const VaccineDialog = dynamic(
  () => import('../../../../components/clinic/vaccine-dialog').then((m) => m.VaccineDialog),
  { ssr: false },
);

/** Children with a dose late or nearly due, and the facility's vaccine schedule. */
export default function ImmunizationsPage() {
  const { may, writable } = useClinicAccess();
  const follows = may('records.view') && (may('records.write') || may('nursing.write'));
  return (
    <>
      <div className="t-ph">
        <h1>{tr('التطعيمات')}</h1>
      </div>
      {follows ? <Due /> : null}
      <Catalogue manage={writable && may('setup.manage')} />
    </>
  );
}

function Due() {
  const { access } = useSession();
  const list = useLoad(() => api<DueChildren>(`${CLN}/immunization-due`), '', CLINIC_ERRORS);
  const data = list.data;
  if (!data) return <Pending error={list.error} retry={list.reload} />;
  const company = access.company.tradeName ?? access.company.legalName;
  return (
    <section className="t-panel" aria-labelledby="h-due">
      <div className="t-panel-h">
        <h2 id="h-due">{tr('أطفال لهم جرعات مستحقة أو متأخرة')}</h2>
      </div>
      {data.total > data.rows.length ? (
        <p className="t-panel-b t-muted">
          {tr('يظهر أحدث {shown} من {total}.', { shown: data.rows.length, total: data.total })}
        </p>
      ) : null}
      {data.rows.length ? (
        <ul className="t-rows">
          {data.rows.map((r) => {
            const number = whatsappNumber(r.phone, access.company.countryCode);
            return (
              <li key={r.patientId} style={{ flexWrap: 'wrap' }}>
                <span className="t-grow">
                  <Link href={`/clinic/patients/${r.patientId}`}>
                    <b>{r.name}</b>
                  </Link>
                  <small>
                    <bdi dir="ltr">{r.fileNo}</bdi>
                    {r.phone ? (
                      <>
                        {' · '}
                        <a href={`tel:${r.phone}`} dir="ltr">
                          {r.phone}
                        </a>
                      </>
                    ) : null}
                  </small>
                  {r.doses.map((d) => (
                    <small key={d.vaccine}>
                      {d.vaccine} · {tr('الجرعة {n}', { n: d.doseNo })} ·{' '}
                      <bdi dir="ltr">{formatDate(d.dueDate)}</bdi>{' '}
                      <StatusBadge status={d.state} of={DOSE_STATE} />
                    </small>
                  ))}
                </span>
                {number ? (
                  <a
                    className="t-btn t-btn-secondary"
                    href={whatsappLink(number, vaccineMessage(company, r))}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {tr('واتساب')}
                  </a>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <Empty title={tr('لا توجد جرعات مستحقة')} icon="info" />
      )}
    </section>
  );
}

function Catalogue({ manage }: { manage: boolean }) {
  const list = useLoad(() => api<Vaccine[]>(`${CLN}/vaccines`), '', CLINIC_ERRORS);
  const [editing, setEditing] = useState<Vaccine | 'new' | null>(null);
  const vaccines = list.data;
  if (!vaccines) return <Pending error={list.error} retry={list.reload} />;
  return (
    <section className="t-panel" aria-labelledby="h-vaccines">
      <div className="t-panel-h">
        <h2 id="h-vaccines">{tr('جدول اللقاحات')}</h2>
        {manage ? (
          <button
            type="button"
            className="t-btn t-btn-secondary t-push"
            onClick={() => setEditing('new')}
          >
            {tr('إضافة لقاح')}
          </button>
        ) : null}
      </div>
      {vaccines.length ? (
        <ul className="t-rows">
          {vaccines.map((v) => (
            <li key={v.id}>
              <span className="t-grow">
                <b>{v.name}</b>
                <small>
                  {v.doses
                    .map((d) =>
                      tr('الجرعة {n}: {age}', {
                        n: d.doseNo,
                        age: doseAgeText(d.dueAge, d.dueUnit),
                      }),
                    )
                    .join(' · ')}
                  {v.item ? ` · ${v.item}` : ''}
                </small>
              </span>
              {v.isActive ? null : <span className="t-badge">{tr('موقوف')}</span>}
              {manage ? (
                <button type="button" className="t-btn t-btn-ghost" onClick={() => setEditing(v)}>
                  {tr('تعديل')}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <Empty
          title={tr('أضف لقاحات منشأتك ومواعيد جرعاتها حسب الجدول المعتمد لديكم.')}
          icon="info"
        />
      )}
      {editing ? (
        <VaccineDialog
          vaccine={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            list.reload();
          }}
        />
      ) : null}
    </section>
  );
}
