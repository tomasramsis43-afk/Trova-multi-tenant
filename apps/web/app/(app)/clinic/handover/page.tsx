'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { clock, CLN, useClinicAccess } from '../../../../components/clinic/data';
import {
  HANDOVER_STATUS,
  TEAM,
  type HandoverRow,
  type Team,
  type Ward,
} from '../../../../components/clinic/handover-data';
import {
  errorText,
  grid,
  Pending,
  StatusBadge,
  useLoad,
} from '../../../../components/purchases/common';
import { Alert, Empty, Field, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { CLINIC_ERRORS } from '../../../../lib/messages/clinic';

const wardKey = (w: Ward) => `${w.branchId}:${w.ward ?? ''}`;
const wardName = (ward: string | null) => ward ?? tr('ملاحظة الطوارئ');

/** The handovers of the wards: the past ones by ward and date, and a new one. */
export default function HandoverListPage() {
  const { may, writable } = useClinicAccess();
  const wards = useLoad(
    () => api<{ today: string; wards: Ward[] }>(`${CLN}/handover-wards`),
    '',
    CLINIC_ERRORS,
  );
  const [ward, setWard] = useState('');
  const [date, setDate] = useState('');
  const params = new URLSearchParams();
  const chosen = wards.data?.wards?.find((w) => wardKey(w) === ward);
  if (chosen) {
    params.set('branchId', chosen.branchId);
    if (chosen.ward === null) params.set('emergency', 'true');
    else params.set('ward', chosen.ward);
  }
  if (date) {
    params.set('from', date);
    params.set('to', date);
  }
  const query = params.toString();
  const list = useLoad(
    async () => ({ query, rows: await api<HandoverRow[]>(`${CLN}/handovers?${query}`) }),
    query,
    CLINIC_ERRORS,
  );
  const rows = list.data?.query === query ? list.data.rows : null;
  const options = wards.data?.wards ?? [];
  const branches = new Set(options.map((w) => w.branchId)).size;
  const label = (w: Ward) =>
    branches > 1 ? `${wardName(w.ward)} · ${w.branch}` : wardName(w.ward);

  return (
    <>
      <div className="t-ph">
        <h1>{tr('تسليم الوردية')}</h1>
      </div>
      {!wards.data ? <Pending error={wards.error} retry={wards.reload} /> : null}
      {wards.data && writable && (may('records.write') || may('nursing.write')) ? (
        <NewHandover
          today={wards.data.today}
          options={options.map((w) => [wardKey(w), label(w), w] as const)}
        />
      ) : null}
      <div className="t-row" style={{ flexWrap: 'wrap', alignItems: 'end', marginTop: 12 }}>
        <SelectField label={tr('الجناح')} value={ward} onChange={(e) => setWard(e.target.value)}>
          <option value="">{tr('كل الأجنحة')}</option>
          {options.map((w) => (
            <option key={wardKey(w)} value={wardKey(w)}>
              {label(w)}
            </option>
          ))}
        </SelectField>
        <Field
          label={tr('اليوم')}
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
      </div>
      {!rows ? (
        <Pending error={list.error} retry={list.reload} />
      ) : (
        <section className="t-panel">
          {rows.length ? (
            <div className="t-tablewrap">
              <table className="t-table t-cardlist">
                <thead>
                  <tr>
                    <th>{tr('الجناح')}</th>
                    <th>{tr('الوردية')}</th>
                    <th>{tr('الفريق')}</th>
                    <th>{tr('كاتبها')}</th>
                    <th>{tr('مستلمها')}</th>
                    <th>{tr('الحالة')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td data-label={tr('الجناح')} className="c-title">
                        <Link href={`/clinic/handover/${r.id}`}>
                          {wardName(r.ward)}
                          {branches > 1 ? ` · ${r.branch}` : ''}
                        </Link>
                      </td>
                      <td data-label={tr('الوردية')}>
                        <bdi>{r.shift}</bdi> · <bdi dir="ltr">{formatDate(r.date)}</bdi>{' '}
                        <bdi dir="ltr">{clock(r.minute)}</bdi>
                      </td>
                      <td data-label={tr('الفريق')}>{tr(TEAM[r.team])}</td>
                      <td data-label={tr('كاتبها')}>{r.writer}</td>
                      <td data-label={tr('مستلمها')}>{r.receiver}</td>
                      <td data-label={tr('الحالة')}>
                        <StatusBadge status={r.status} of={HANDOVER_STATUS} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title={tr('لا توجد تسليمات')} icon="info" />
          )}
        </section>
      )}
    </>
  );
}

function NewHandover({
  today,
  options,
}: {
  today: string;
  options: (readonly [string, string, Ward])[];
}) {
  const router = useRouter();
  const { may } = useClinicAccess();
  const [ward, setWard] = useState('');
  const [team, setTeam] = useState<Team>('nursing');
  const [shift, setShift] = useState('');
  const [date, setDate] = useState(today);
  const [time, setTime] = useState(() => new Date().toTimeString().slice(0, 5));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = options.find(([k]) => k === ward)?.[2];

  async function open() {
    setBusy(true);
    setError(null);
    const [h, m] = time.split(':').map(Number);
    try {
      const { id } = await api<{ id: string }>(`${CLN}/handovers`, {
        method: 'POST',
        body: {
          branchId: chosen!.branchId,
          ward: chosen!.ward,
          team,
          shift: shift.trim(),
          date,
          minute: h! * 60 + m!,
        },
      });
      router.push(`/clinic/handover/${id}`);
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }

  return (
    <section className="t-panel" aria-labelledby="h-new">
      <div className="t-panel-h">
        <h2 id="h-new">{tr('تسليم جديد')}</h2>
      </div>
      <div className="t-panel-b" style={{ display: 'grid', gap: 12 }}>
        {error ? <Alert tone="bad" title={error} /> : null}
        <div style={grid}>
          <SelectField label={tr('الجناح')} value={ward} onChange={(e) => setWard(e.target.value)}>
            <option value="">{tr('اختر')}</option>
            {options.map(([k, text]) => (
              <option key={k} value={k}>
                {text}
              </option>
            ))}
          </SelectField>
          <SelectField
            label={tr('الفريق')}
            value={team}
            onChange={(e) => setTeam(e.target.value as Team)}
          >
            <option value="nursing">{tr(TEAM.nursing)}</option>
            {may('records.write') ? <option value="doctors">{tr(TEAM.doctors)}</option> : null}
          </SelectField>
          <Field
            label={tr('الوردية (صباحية، مسائية، ليلية)')}
            maxLength={60}
            value={shift}
            onChange={(e) => setShift(e.target.value)}
          />
          <Field
            label={tr('اليوم')}
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
          <Field
            label={tr('الساعة')}
            type="time"
            value={time}
            onChange={(e) => setTime(e.target.value)}
          />
        </div>
        <button
          type="button"
          className="t-btn t-btn-primary"
          style={{ justifySelf: 'start' }}
          disabled={busy || !chosen || !shift.trim() || !date || !time}
          onClick={() => void open()}
        >
          {tr('فتح التسليم')}
        </button>
      </div>
    </section>
  );
}
