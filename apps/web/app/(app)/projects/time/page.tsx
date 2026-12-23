'use client';

import Link from 'next/link';
import { useState } from 'react';
import { canLogTime, TIME, type TimeList } from '../../../../components/projects/data';
import { TimeDialog } from '../../../../components/projects/time-dialog';
import { TimeTable } from '../../../../components/projects/time-table';
import { Messages, useLoad } from '../../../../components/sales/common';
import { Field, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { today } from '../../../../lib/ledger';
import { useSession } from '../../../../lib/session';
import { tr } from '../../../../lib/i18n';

/** The seven days around today; the week starts on Saturday in Egypt, Sunday elsewhere. */
function thisWeek(country: string): [string, string] {
  const first = country === 'EG' ? 6 : 0;
  const d = new Date(`${today()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() - first + 7) % 7));
  const from = d.toISOString().slice(0, 10);
  d.setUTCDate(d.getUTCDate() + 6);
  return [from, d.toISOString().slice(0, 10)];
}

export default function TimePage() {
  const { access } = useSession();
  const [[from, to], setRange] = useState(() => thisWeek(access.company.countryCode));
  const query = new URLSearchParams({
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  }).toString();
  const list = useLoad(
    async () => ({ query, ...(await api<TimeList>(`${TIME}?${query}`)) }),
    query,
  );
  const data = list.data?.query === query ? list.data : null;
  const [adding, setAdding] = useState(false);

  return (
    <>
      <div className="t-ph">
        <h1>{tr('ساعات العمل')}</h1>
        <div className="t-row t-push">
          <Link href="/projects" className="t-btn t-btn-secondary">
            {tr('المشاريع')}
          </Link>
          {canLogTime(access) ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => setAdding(true)}>
              {tr('تسجيل وقت')}
            </button>
          ) : null}
        </div>
      </div>
      <Messages error={list.error} />
      <div className="t-row" style={{ alignItems: 'flex-end' }}>
        <Field
          label={tr('من')}
          type="date"
          value={from}
          onChange={(e) => setRange([e.target.value, to])}
        />
        <Field
          label={tr('إلى')}
          type="date"
          value={to}
          onChange={(e) => setRange([from, e.target.value])}
        />
      </div>
      {!data ? (
        list.error ? null : (
          <Loading />
        )
      ) : (
        <section className="t-panel">
          <TimeTable list={data} showProject onChange={list.reload} />
        </section>
      )}
      {adding ? (
        <TimeDialog
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            list.reload();
          }}
        />
      ) : null}
    </>
  );
}
