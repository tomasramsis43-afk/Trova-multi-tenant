'use client';

import { COURSES, R, useRun, type MenuSection } from './data';
import { Alert } from '../ui';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';

/** Which course each section is served in, for tables eating in. */
export function CourseList({
  sections,
  onChanged,
}: {
  sections: MenuSection[];
  onChanged: () => void;
}) {
  const { busy, error, run } = useRun();
  if (!sections.length) return null;

  async function set(id: string, course: number | null) {
    await run(() => api(`${R}/sections/${id}/course`, { method: 'PUT', body: { course } }));
    onChanged();
  }

  return (
    <section className="t-panel" aria-label={tr('ترتيب التقديم')}>
      <div className="t-panel-h">
        <h2>{tr('ترتيب التقديم')}</h2>
      </div>
      <p className="t-muted">
        {tr('المرحلة اللاحقة تنتظر في المطبخ حتى يطلبها النادل. «فورًا» تُحضَّر عند الإرسال.')}
      </p>
      {error ? <Alert tone="bad" title={error} /> : null}
      {sections.map((s) => (
        <label key={s.id} className="t-field">
          <span>{s.name}</span>
          <select
            className="t-input"
            disabled={busy}
            value={s.course ?? ''}
            onChange={(e) => void set(s.id, e.target.value ? Number(e.target.value) : null)}
          >
            <option value="">{tr('فورًا')}</option>
            {COURSES.map(([n, name]) => (
              <option key={n} value={n}>
                {tr(name)}
              </option>
            ))}
          </select>
        </label>
      ))}
    </section>
  );
}
