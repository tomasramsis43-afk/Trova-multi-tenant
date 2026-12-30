'use client';

import { BloodPanel } from '../../../../../components/clinic/blood-panel';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  ageOf,
  CLN,
  clock,
  GENDER,
  STATUS,
  useClinicAccess,
  type Patient,
} from '../../../../../components/clinic/data';
import { ConsentPanel } from '../../../../../components/clinic/consents';
import { DiagnosisText } from '../../../../../components/clinic/diagnoses';
import { ImmunizationPanel } from '../../../../../components/clinic/immunization-panel';
import { PatientReports } from '../../../../../components/clinic/medical-report';
import { MergeHistory } from '../../../../../components/clinic/merge-history';
import { PatientResults } from '../../../../../components/clinic/patient-results';
import { Pending, StatusBadge, useLoad } from '../../../../../components/purchases/common';
import { Empty } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatDate } from '../../../../../lib/format';
import { today } from '../../../../../lib/ledger';
import { CLINIC_ERRORS } from '../../../../../lib/messages/clinic';
import { tr } from '../../../../../lib/i18n';

const PatientDialog = dynamic(
  () => import('../../../../../components/clinic/patient-dialog').then((m) => m.PatientDialog),
  { ssr: false },
);
const BookDialog = dynamic(
  () => import('../../../../../components/clinic/book-dialog').then((m) => m.BookDialog),
  { ssr: false },
);

const MergeDialog = dynamic(
  () => import('../../../../../components/clinic/merge-dialog').then((m) => m.MergeDialog),
  { ssr: false },
);

export default function ClinicPatientPage() {
  const { id } = useParams<{ id: string }>();
  const { may, writable } = useClinicAccess();
  const file = useLoad(() => api<Patient>(`${CLN}/patients/${id}`), id, CLINIC_ERRORS);
  const [editing, setEditing] = useState(false);
  const [booking, setBooking] = useState(false);
  const [merging, setMerging] = useState(false);
  const router = useRouter();
  const p = file.data;
  const keptId = p?.mergedInto?.id;
  // A merged file is only a pointer: go to the file that was kept.
  useEffect(() => {
    if (keptId) router.replace(`/clinic/patients/${keptId}`);
  }, [keptId, router]);
  if (!p || keptId) return <Pending error={file.error} retry={file.reload} />;
  const age = ageOf(p.birthDate, today());
  const info: [string, string | null][] = [
    [tr('رقم الملف'), p.fileNo],
    [tr('ملفات دُمجت فيه'), p.mergedFiles?.join(tr('، ')) || null],
    [tr('الجوال'), p.phone],
    [tr('رقم الهوية'), p.nationalId],
    [tr('العمر'), age === null ? null : String(age)],
    [tr('النوع'), p.gender ? tr(GENDER[p.gender]) : null],
    [tr('العنوان'), p.address],
    [tr('للتواصل في الطوارئ'), p.emergencyContact],
    [tr('شركة التأمين'), p.insurance?.insurer ?? null],
    [tr('رقم العضوية'), p.insurance?.memberNo ?? null],
    [tr('انتهاء الوثيقة'), p.insurance?.policyExpiry ?? null],
  ];
  const medical: [string, string | null][] = p.medical
    ? [
        [tr('فصيلة الدم'), p.medical.bloodGroup],
        [tr('الحساسية'), p.medical.allergies],
        [tr('أمراض مزمنة'), p.medical.chronic],
        [tr('ملاحظات طبية'), p.medical.medicalNotes],
      ]
    : [];
  const list = (rows: [string, string | null][]) => (
    <dl>
      {rows
        .filter(([, v]) => v)
        .map(([k, v]) => (
          <div key={k} className="t-row">
            <dt className="t-muted">{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
    </dl>
  );

  return (
    <>
      <div className="t-ph">
        <h1>{p.name}</h1>
        {writable ? (
          <div className="t-row t-push">
            {may('appointments.manage') ? (
              <button
                type="button"
                className="t-btn t-btn-primary"
                onClick={() => setBooking(true)}
              >
                {tr('حجز موعد')}
              </button>
            ) : null}
            {may('patients.manage') ? (
              <button
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() => setEditing(true)}
              >
                {tr('تعديل')}
              </button>
            ) : null}
            {may('patients.merge') && may('records.view') && may('records.write') ? (
              <button
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() => setMerging(true)}
              >
                {tr('دمج ملف مكرر')}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      <section className="t-panel">
        <div className="t-panel-b">{list(info)}</div>
      </section>
      {p.medical ? (
        <section className="t-panel" aria-labelledby="h-medical">
          <div className="t-panel-h">
            <h2 id="h-medical">{tr('الملف الطبي')}</h2>
          </div>
          <div className="t-panel-b">
            {medical.some(([, v]) => v) ? (
              list(medical)
            ) : (
              <p className="t-muted">{tr('لم يُسجل شيء بعد.')}</p>
            )}
          </div>
        </section>
      ) : null}
      {may('records.view') ? <PatientResults patientId={p.id} /> : null}
      {may('records.view') ? <PatientReports patientId={p.id} /> : null}
      {may('records.view') ? <ImmunizationPanel patientId={p.id} /> : null}
      <BloodPanel patientId={p.id} />
      <section className="t-panel" aria-labelledby="h-visits">
        <div className="t-panel-h">
          <h2 id="h-visits">{tr('الزيارات والمواعيد')}</h2>
        </div>
        {p.appointments.length ? (
          <div className="t-tablewrap">
            <table className="t-table t-cardlist">
              <thead>
                <tr>
                  <th>{tr('اليوم')}</th>
                  <th>{tr('الساعة')}</th>
                  <th>{tr('الطبيب')}</th>
                  <th>{tr('الحالة')}</th>
                  {p.medical ? <th>{tr('التشخيص')}</th> : null}
                </tr>
              </thead>
              <tbody>
                {p.appointments.map((a) => (
                  <tr key={a.id}>
                    <td data-label={tr('اليوم')}>
                      {formatDate(a.date)}{' '}
                      {a.emergency ? <span className="t-badge is-bad">{tr('طوارئ')}</span> : null}
                    </td>
                    <td data-label={tr('الساعة')}>
                      {a.startMinute === null ? tr('بدون موعد') : clock(a.startMinute)}
                    </td>
                    <td data-label={tr('الطبيب')}>{a.doctor}</td>
                    <td data-label={tr('الحالة')}>
                      <StatusBadge status={a.status} of={STATUS} />
                    </td>
                    {p.medical ? (
                      <td data-label={tr('التشخيص')}>
                        {['arrived', 'in_room', 'done'].includes(a.status) ? (
                          <Link href={`/clinic/visits/${a.id}`}>
                            {a.diagnoses?.length
                              ? a.diagnoses.map((d, i) => (
                                  <span key={i}>
                                    {i ? ' · ' : ''}
                                    <DiagnosisText d={d} />
                                  </span>
                                ))
                              : (a.diagnosis ?? tr('الكشف'))}
                          </Link>
                        ) : null}
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty title={tr('لا توجد مواعيد بعد')} icon="info" />
        )}
      </section>
      <ConsentPanel source={{ patientId: p.id }} />
      {p.mergedFiles?.length && may('records.view') ? <MergeHistory patientId={p.id} /> : null}
      {merging ? (
        <MergeDialog
          patient={p}
          onClose={() => setMerging(false)}
          // The panels below load by themselves: the whole page is read again.
          onMerged={() => window.location.reload()}
        />
      ) : null}
      {editing ? (
        <PatientDialog
          patient={p}
          onClose={() => setEditing(false)}
          onStale={file.reload}
          onSaved={() => {
            setEditing(false);
            file.reload();
          }}
        />
      ) : null}
      {booking ? (
        <BookDialog
          patient={{ id: p.id, name: p.name }}
          onClose={() => setBooking(false)}
          onSaved={() => {
            setBooking(false);
            file.reload();
          }}
        />
      ) : null}
    </>
  );
}
