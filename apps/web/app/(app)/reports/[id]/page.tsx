'use client';

import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { ReportView } from '../../../../components/reports/report-view';
import { Empty, Loading } from '../../../../components/ui';
import { tr } from '../../../../lib/i18n';
import { today } from '../../../../lib/ledger';
import { REPORTS, suitsReport } from '../../../../lib/reports';
import { periodRange } from '../../../../lib/reports/periods';
import { useSession } from '../../../../lib/session';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** One report. The period and branch live in the address, so a link opens what was seen. */
function Addressed() {
  const { id } = useParams<{ id: string }>();
  const { access } = useSession();
  const params = useSearchParams();
  const router = useRouter();
  const report = REPORTS.find((r) => r.id === id);
  if (!report || !suitsReport(report, access)) {
    return (
      <Empty title={tr('التقرير غير موجود.')} icon="info">
        <Link href="/reports">{tr('كل التقارير')}</Link>
      </Empty>
    );
  }
  const month = periodRange('month', today());
  const day = (name: 'from' | 'to') => {
    const v = params?.get(name) ?? '';
    return DAY.test(v) && !Number.isNaN(Date.parse(v)) ? v : month[name];
  };
  return (
    <ReportView
      key={report.id}
      report={report}
      from={day('from')}
      to={day('to')}
      branchId={params?.get('branch') ?? ''}
      onChange={(next) => {
        const query = new URLSearchParams({ from: next.from, to: next.to });
        if (next.branchId) query.set('branch', next.branchId);
        router.replace(`/reports/${report.id}?${query}`, { scroll: false });
      }}
    />
  );
}

export default function ReportPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Addressed />
    </Suspense>
  );
}
