'use client';

import { tr } from '../../lib/i18n';
import type { Triage } from './data';
import { CONSCIOUSNESS, LEVELS, type Level } from './emergency-board';

/** Always the number and the name: the colour alone says nothing. */
export function LevelBadge({ level }: { level: number | null }) {
  if (level === null) return <span className="t-badge is-warn">{tr('لم يُفرز')}</span>;
  const l = LEVELS[level as Level];
  return (
    <span className={`t-badge ${l.tone}`}>
      {level} · {tr(l.name)}
    </span>
  );
}

/** The vital signs that were taken, each with its name. */
export function Vitals({ triage: t }: { triage: Triage }) {
  const pressure =
    t.bpSystolic != null || t.bpDiastolic != null
      ? `${t.bpSystolic ?? '—'}/${t.bpDiastolic ?? '—'}`
      : null;
  const facts: [string, string | number | null | undefined][] = [
    [tr('الضغط'), pressure],
    [tr('النبض'), t.pulse],
    [tr('الحرارة'), t.temperature],
    [tr('الأكسجين %'), t.oxygen],
    [tr('معدل التنفس'), t.respiration],
    [tr('شدة الألم من 10'), t.pain],
  ];
  const taken = facts.filter(([, v]) => v != null);
  if (!taken.length && !t.consciousness && !t.note) return null;
  return (
    <div className="t-row" style={{ flexWrap: 'wrap', columnGap: 16, rowGap: 4 }}>
      {taken.map(([k, v]) => (
        <span key={k}>
          {k}: <bdi dir="ltr">{v}</bdi>
        </span>
      ))}
      {t.consciousness ? (
        <span>
          {tr('مستوى الوعي')}: {tr(CONSCIOUSNESS[t.consciousness])}
        </span>
      ) : null}
      {t.note ? <span className="t-muted">{t.note}</span> : null}
    </div>
  );
}
