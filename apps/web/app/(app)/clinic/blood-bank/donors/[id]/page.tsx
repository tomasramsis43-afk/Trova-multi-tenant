'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import {
  COMPONENT,
  groupName,
  QUESTIONS,
  type Donor,
} from '../../../../../../components/clinic/blood-data';
import { DonationDialog, UnitDialog } from '../../../../../../components/clinic/blood-dialogs';
import { CLN, GENDER, useClinicAccess } from '../../../../../../components/clinic/data';
import { Pending, useLoad } from '../../../../../../components/purchases/common';
import { Alert, Empty } from '../../../../../../components/ui';
import { api } from '../../../../../../lib/api';
import { formatDate } from '../../../../../../lib/format';
import { tr } from '../../../../../../lib/i18n';
import { CLINIC_ERRORS } from '../../../../../../lib/messages/clinic';

/** A donor's file: visits, answers and the units each one gave. */
export default function DonorPage() {
  const { id } = useParams<{ id: string }>();
  const { writable } = useClinicAccess();
  const file = useLoad(() => api<Donor>(`${CLN}/blood/donors/${id}`), id, CLINIC_ERRORS);
  const [donating, setDonating] = useState(false);
  const [unitFor, setUnitFor] = useState<{ id: string; date: string } | null>(null);
  const d = file.data;
  if (!d) return <Pending error={file.error} retry={file.reload} />;
  const done = () => {
    setDonating(false);
    setUnitFor(null);
    file.reload();
  };
  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{d.name}</h1>
          <p className="t-muted">
            <bdi dir="ltr">{d.number}</bdi>
            {d.phone ? (
              <>
                {' '}
                · <bdi dir="ltr">{d.phone}</bdi>
              </>
            ) : null}
            {d.nationalId ? (
              <>
                {' '}
                · <bdi dir="ltr">{d.nationalId}</bdi>
              </>
            ) : null}
            {d.birthDate ? (
              <>
                {' '}
                · <bdi dir="ltr">{formatDate(d.birthDate)}</bdi>
              </>
            ) : null}
            {d.gender ? ` · ${tr(GENDER[d.gender])}` : ''}
          </p>
        </div>
        <Link className="t-btn t-btn-ghost t-push" href="/clinic/blood-bank">
          {tr('رجوع')}
        </Link>
      </div>
      {d.blocked ? (
        <Alert tone="bad" title={tr('لا يُقبل منه تبرع: ظهر فحص إيجابي في وحدة سابقة.')} />
      ) : null}
      {writable && !d.blocked ? (
        <button type="button" className="t-btn t-btn-primary" onClick={() => setDonating(true)}>
          {tr('تبرع جديد')}
        </button>
      ) : null}
      <section className="t-panel">
        {d.donations.length ? (
          <ul className="t-rows">
            {d.donations.map((x) => (
              <li key={x.id}>
                <span className="t-grow">
                  <b>
                    <bdi dir="ltr">{formatDate(x.date)}</bdi> ·{' '}
                    {x.accepted ? tr('تبرع مقبول') : tr('تبرع مرفوض')}
                  </b>
                  {x.refused.length ? (
                    <small>{x.refused.map((k) => tr(QUESTIONS[k])).join(' · ')}</small>
                  ) : null}
                  {x.note ? <small>{x.note}</small> : null}
                  {x.units.map((u) => (
                    <small key={u.id}>
                      <Link href={`/clinic/blood-bank/units/${u.id}`}>
                        <bdi dir="ltr">{u.unitNo}</bdi> · {tr(COMPONENT[u.component])} ·{' '}
                        <bdi dir="ltr">{groupName(u)}</bdi>
                      </Link>
                    </small>
                  ))}
                </span>
                {x.accepted && writable ? (
                  <button
                    type="button"
                    className="t-btn t-btn-secondary"
                    onClick={() => setUnitFor({ id: x.id, date: x.date })}
                  >
                    {tr('إضافة وحدة منه')}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <Empty title={tr('لا توجد تبرعات')} icon="info" />
        )}
      </section>
      {donating ? (
        <DonationDialog donorId={id} onClose={() => setDonating(false)} onDone={done} />
      ) : null}
      {unitFor ? (
        <UnitDialog donation={unitFor} onClose={() => setUnitFor(null)} onDone={done} />
      ) : null}
    </>
  );
}
