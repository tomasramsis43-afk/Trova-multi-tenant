'use client';

import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { Pending, useLoad } from '../purchases/common';
import { CLN } from './data';
import {
  MERGE_FIELDS,
  MERGE_TABLE_LABELS,
  mergeValue,
  type MergeField,
  type MergeRecord,
  type MergeSide,
} from './merge-data';
import { tr } from '../../lib/i18n';

const MEDICAL = { allergies: 'الحساسية', chronic: 'أمراض مزمنة', medicalNotes: 'ملاحظات طبية' };

/** What was merged into this file, and what the merged file said before. */
export function MergeHistory({ patientId }: { patientId: string }) {
  const log = useLoad(
    () => api<MergeRecord[]>(`${CLN}/patients/${patientId}/merges`),
    patientId,
    CLINIC_ERRORS,
  );
  const values = (before: Record<string, unknown>): [string, string][] => [
    ...(Object.keys(MERGE_FIELDS) as MergeField[]).map((f): [string, string] => [
      MERGE_FIELDS[f],
      mergeValue(before as unknown as MergeSide, f, tr),
    ]),
    ...(Object.keys(MEDICAL) as (keyof typeof MEDICAL)[]).map((f): [string, string] => [
      MEDICAL[f],
      (before[f] as string | null) ?? '',
    ]),
  ];
  return (
    <section className="t-panel" aria-labelledby="h-merges">
      <div className="t-panel-h">
        <h2 id="h-merges">{tr('سجل الدمج')}</h2>
      </div>
      <div className="t-panel-b">
        {!log.data ? (
          <Pending error={log.error} retry={log.reload} />
        ) : (
          log.data.map((r) => (
            <details key={r.fileNo} style={{ marginBottom: 8 }}>
              <summary>
                {tr('الملف {from} في الملف {into}', { from: r.fileNo, into: r.into })}
                {' · '}
                {formatDate(r.at.slice(0, 10))}
                {r.by ? ` · ${r.by}` : ''}
              </summary>
              <p>{r.reason}</p>
              <p className="t-muted">
                {Object.entries(r.moved)
                  .filter(([t, n]) => n > 0 && MERGE_TABLE_LABELS[t])
                  .map(([t, n]) => `${tr(MERGE_TABLE_LABELS[t]!)}: ${n}`)
                  .join(tr('، '))}
              </p>
              <strong>{tr('بيانات الملف المكرر قبل الدمج')}</strong>
              <dl>
                {values(r.before.merged)
                  .filter(([, v]) => v)
                  .map(([k, v]) => (
                    <div key={k} className="t-row">
                      <dt className="t-muted">{tr(k)}</dt>
                      <dd style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{v}</dd>
                    </div>
                  ))}
              </dl>
            </details>
          ))
        )}
      </div>
    </section>
  );
}
