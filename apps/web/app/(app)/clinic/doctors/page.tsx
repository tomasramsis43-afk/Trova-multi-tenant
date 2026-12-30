'use client';

import dynamic from 'next/dynamic';
import { useState } from 'react';
import { CallDisplaysPanel } from '../../../../components/clinic/call-displays';
import { useClinicAccess, useDoctors, type Doctor } from '../../../../components/clinic/data';
import { ConsentTemplatesPanel } from '../../../../components/clinic/consent-templates';
import { DiagnosisCodesPanel } from '../../../../components/clinic/diagnosis-codes';
import { WebRequestsSetting } from '../../../../components/clinic/web-requests-setting';
import { BillingSettingsPanel } from '../../../../components/clinic/billing-settings';
import { Pending } from '../../../../components/purchases/common';
import { Empty } from '../../../../components/ui';
import { currencyLabel, formatAmount } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';

const DoctorDialog = dynamic(
  () => import('../../../../components/clinic/doctor-dialog').then((m) => m.DoctorDialog),
  { ssr: false },
);

const ScheduleDialog = dynamic(
  () => import('../../../../components/clinic/schedule-dialog').then((m) => m.ScheduleDialog),
  { ssr: false },
);

export default function ClinicDoctorsPage() {
  const { access, may, writable } = useClinicAccess();
  const manage = may('setup.manage') && writable;
  // The desk records absences; the working week is set up with the doctors.
  const absences = (manage || may('appointments.manage')) && writable;
  const [scheduleOf, setScheduleOf] = useState<Doctor | null>(null);
  const doctors = useDoctors();
  const [open, setOpen] = useState<Doctor | 'new' | null>(null);

  return (
    <>
      <div className="t-ph">
        <h1>{tr('الأطباء')}</h1>
        {manage ? (
          <div className="t-row t-push">
            <button type="button" className="t-btn t-btn-primary" onClick={() => setOpen('new')}>
              {tr('طبيب جديد')}
            </button>
          </div>
        ) : null}
      </div>
      {!doctors.data ? (
        <Pending error={doctors.error} retry={doctors.reload} />
      ) : (
        <section className="t-panel">
          {doctors.data.length ? (
            <div className="t-tablewrap">
              <table className="t-table t-cardlist">
                <thead>
                  <tr>
                    <th>{tr('الطبيب')}</th>
                    <th>{tr('القسم')}</th>
                    <th>{tr('سعر الكشف')}</th>
                    <th>{tr('الحالة')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {doctors.data.map((d) => (
                    <tr key={d.id}>
                      <td data-label={tr('الطبيب')} className="c-title">
                        {d.name}
                        <span className="t-muted"> {d.specialty ?? ''}</span>
                      </td>
                      <td data-label={tr('القسم')}>{d.department.name}</td>
                      <td data-label={tr('سعر الكشف')}>
                        {d.fee
                          ? `${formatAmount(d.fee, 2)} ${currencyLabel(access.company.baseCurrency)}`
                          : ''}
                      </td>
                      <td data-label={tr('الحالة')}>
                        <span className={`t-badge ${d.isActive ? 'is-ok' : 'is-bad'}`}>
                          {d.isActive ? tr('يستقبل حجوزات') : tr('موقوف')}
                        </span>
                      </td>
                      <td>
                        {absences ? (
                          <button
                            type="button"
                            className="t-btn t-btn-ghost"
                            onClick={() => setScheduleOf(d)}
                          >
                            {tr('الدوام والإجازات')}
                          </button>
                        ) : null}
                        {manage ? (
                          <button
                            type="button"
                            className="t-btn t-btn-ghost"
                            onClick={() => setOpen(d)}
                          >
                            {tr('تعديل')}
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title={tr('لا يوجد أطباء بعد')} icon="info" />
          )}
        </section>
      )}
      {manage ? <CallDisplaysPanel /> : null}
      {manage && access.modules.includes('website') ? <WebRequestsSetting /> : null}
      {manage ? <BillingSettingsPanel /> : null}
      {manage ? <DiagnosisCodesPanel /> : null}
      {manage ? <ConsentTemplatesPanel /> : null}
      {scheduleOf ? (
        <ScheduleDialog
          doctor={scheduleOf}
          editHours={manage}
          editAbsences={absences}
          onClose={() => setScheduleOf(null)}
        />
      ) : null}
      {open ? (
        <DoctorDialog
          doctor={open === 'new' ? undefined : open}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setOpen(null);
            doctors.reload();
          }}
        />
      ) : null}
    </>
  );
}
