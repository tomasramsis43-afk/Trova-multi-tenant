'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Pending, useLoad } from '../../../components/purchases/common';
import { Empty, Field } from '../../../components/ui';
import { api } from '../../../lib/api';
import { tr } from '../../../lib/i18n';
import { REPORTS_ERRORS } from '../../../lib/messages/reports';
import { GROUPS, normalize, type GroupId } from '../../../lib/nav';
import { REPORTS, screenReports, suitsReport } from '../../../lib/reports';
import { namesFor } from '../../../lib/sector-screens';
import { useSession } from '../../../lib/session';

/** Every report this person may open, under the section it is about. */
export default function ReportsPage() {
  const { access } = useSession();
  const [query, setQuery] = useState('');
  const open = useLoad(() => api<{ reports: { id: string }[] }>('/v1/reports'), '', REPORTS_ERRORS);
  if (!open.data) return <Pending error={open.error} retry={open.reload} />;

  const ids = new Set(open.data.reports.map((r) => r.id));
  const words = normalize(query).split(' ');
  const cards = [
    ...REPORTS.filter((r) => ids.has(r.id) && suitsReport(r, access)).map((r) => ({
      ...r,
      href: `/reports/${r.id}`,
    })),
    ...screenReports(access),
  ].filter((r) => {
    const hay = normalize(`${tr(r.title)} ${tr(r.about)}`);
    return words.every((w) => hay.includes(w));
  });
  const names = namesFor(access.company.sector).groups;
  // What the business itself does comes first, and the books last.
  const weight = (id: GroupId) =>
    id === 'accounting' ? -1 : REPORTS.filter((r) => r.group === id && ids.has(r.id)).length;
  const groups = GROUPS.filter((g) => cards.some((r) => r.group === g.id)).sort(
    (a, b) => weight(b.id) - weight(a.id),
  );

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('التقارير')}</h1>
          <p>{tr('اختر تقريرًا، ثم حدد الفترة والفرع. كل تقرير يُطبع ويُحمّل ملف Excel.')}</p>
        </div>
      </div>
      <Field
        label={tr('ابحث عن تقرير')}
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {groups.length === 0 ? (
        <Empty
          title={query ? tr('لا يوجد تقرير بهذا الاسم') : tr('لا توجد تقارير متاحة لصلاحياتك')}
          icon="info"
        />
      ) : null}
      {groups.map((g) => (
        <section key={g.id} className="t-report-group" aria-labelledby={`reports-${g.id}`}>
          <h2 id={`reports-${g.id}`}>{tr(names?.[g.id]?.title ?? g.title)}</h2>
          <ul className="t-reports">
            {cards
              .filter((r) => r.group === g.id)
              .map((r) => (
                <li key={r.href}>
                  <Link href={r.href} className="t-report-card">
                    <strong>{tr(r.title)}</strong>
                    <span>{tr(r.about)}</span>
                  </Link>
                </li>
              ))}
          </ul>
        </section>
      ))}
    </>
  );
}
