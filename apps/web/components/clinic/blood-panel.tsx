'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { suits } from '../../lib/sector-screens';
import { useSession } from '../../lib/session';
import { Pending, useLoad } from '../purchases/common';
import { COMPONENT, groupName, URGENCY, type PatientBlood } from './blood-data';
import { GroupDialog, RequestDialog } from './blood-dialogs';
import { CLN, orAbsent, useClinicAccess } from './data';

/** On the patient file: the verified blood group and the transfusion requests. */
export function BloodPanel({ patientId }: { patientId: string }) {
  const { access } = useSession();
  const { may } = useClinicAccess();
  const shown = suits('clinic-blood-bank', access) && (may('blood.manage') || may('records.view'));
  return shown ? <Panel patientId={patientId} /> : null;
}

function Panel({ patientId }: { patientId: string }) {
  const { may, writable } = useClinicAccess();
  const load = useLoad(
    () => orAbsent(api<PatientBlood>(`${CLN}/patients/${patientId}/blood`)),
    patientId,
    CLINIC_ERRORS,
  );
  const [dialog, setDialog] = useState<'group' | 'request' | null>(null);
  const data = load.data;
  // A server without the blood bank has no such route: the file stays as it was.
  if (data === 'absent' || (!data && !load.error)) return null;
  // Any other failure is said: an empty place would read as «no group, no requests».
  if (!data || load.error) {
    return (
      <section className="t-panel" aria-labelledby="h-blood">
        <div className="t-panel-h">
          <h2 id="h-blood">{tr('بنك الدم')}</h2>
        </div>
        <div className="t-panel-b">
          <Pending error={load.error} retry={load.reload} />
        </div>
      </section>
    );
  }
  const group = data.groups[0];
  const done = () => {
    setDialog(null);
    load.reload();
  };
  return (
    <section className="t-panel" aria-labelledby="h-blood">
      <div className="t-panel-h">
        <h2 id="h-blood">{tr('بنك الدم')}</h2>
      </div>
      <div className="t-panel-b" style={{ display: 'grid', gap: 8 }}>
        <div>
          <b>{tr('فصيلة الدم المؤكدة')}:</b>{' '}
          {group ? (
            <>
              <bdi dir="ltr">{groupName(group)}</bdi> · {tr('أكّدها')} <bdi>{group.by}</bdi> ·{' '}
              <bdi dir="ltr">{formatDateTime(group.at)}</bdi>
            </>
          ) : (
            tr('لم تُؤكَّد بعد')
          )}
        </div>
        <div className="t-row" style={{ flexWrap: 'wrap', gap: 8 }}>
          {may('blood.manage') && writable ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => setDialog('group')}
            >
              {tr('تأكيد الفصيلة')}
            </button>
          ) : null}
          {may('records.write') && writable ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={() => setDialog('request')}
            >
              {tr('طلب نقل دم')}
            </button>
          ) : null}
        </div>
        {data.requests.length ? (
          <ul className="t-rows">
            {data.requests.map((r) => (
              <li key={r.id}>
                <span className="t-grow">
                  <Link href={`/clinic/blood-bank/requests/${r.id}`}>
                    <bdi dir="ltr">{r.number}</bdi> · {tr(COMPONENT[r.component])} × {r.units}
                  </Link>
                  <small>
                    {tr(URGENCY[r.urgency])} · <bdi dir="ltr">{formatDateTime(r.at)}</bdi>
                    {r.cancelled ? ` · ${tr('ملغى')}` : ''}
                  </small>
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {dialog === 'group' ? (
        <GroupDialog
          patientId={patientId}
          changedFrom={group ? groupName(group) : null}
          onClose={() => setDialog(null)}
          onDone={done}
        />
      ) : null}
      {dialog === 'request' ? (
        <RequestDialog
          patientId={patientId}
          data={data}
          onClose={() => setDialog(null)}
          onDone={done}
        />
      ) : null}
    </section>
  );
}
