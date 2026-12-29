'use client';

import Link from 'next/link';
import { formatDateTime } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { useClinicAccess, type VisitFile } from './data';
import { LevelBadge, Vitals } from './emergency-parts';

/** On the visit screen: the case this visit belongs to and its latest triage, read only. */
export function EmergencyNote({
  emergency: e,
}: {
  emergency: NonNullable<VisitFile['emergency']>;
}) {
  const { may } = useClinicAccess();
  return (
    <section className="t-panel" aria-labelledby="h-er">
      <div className="t-panel-h">
        <h2 id="h-er">{tr('حالة طوارئ رقم {n}', { n: e.caseNo })}</h2>
        <LevelBadge level={e.triage?.level ?? null} />
        {may('emergency.manage') ? (
          <Link className="t-btn t-btn-ghost t-push" href={`/clinic/emergency?case=${e.id}`}>
            {tr('العودة إلى الحالة')}
          </Link>
        ) : null}
      </div>
      <div className="t-panel-b">
        {e.complaint ? (
          <p>
            {tr('الشكوى')}: {e.complaint}
          </p>
        ) : null}
        {e.triage ? (
          <>
            <p className="t-muted">
              {tr('آخر فرز')}: <bdi>{formatDateTime(e.triage.at)}</bdi>
            </p>
            <Vitals triage={e.triage} />
          </>
        ) : null}
      </div>
    </section>
  );
}
