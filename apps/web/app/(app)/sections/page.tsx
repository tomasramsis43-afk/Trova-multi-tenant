'use client';

import Link from 'next/link';
import { useMemo } from 'react';
import { journeyOf } from '../../../lib/journey';
import { navGroups, type GroupId } from '../../../lib/nav';
import { MAX_PINS, usePins } from '../../../lib/pins';
import { useSession } from '../../../lib/session';
import { tr } from '../../../lib/i18n';

const COLUMNS: { title: string; groups: GroupId[] }[] = [
  { title: 'البيع', groups: ['sales', 'pos', 'distribution', 'restaurant', 'web'] },
  {
    title: 'الشراء والتشغيل',
    groups: [
      'purchases',
      'inventory',
      'manufacturing',
      'maintenance',
      'clinic',
      'pharmacy',
      'realestate',
      'hotel',
      'school',
      'fleet',
    ],
  },
  { title: 'المال', groups: ['reports', 'accounting', 'assets', 'approvals'] },
  { title: 'الناس والعمل', groups: ['people', 'projects', 'settings'] },
];

/** Every section this user can open, and which of them stay in the top bar. */
export default function SectionsPage() {
  const { me, access } = useSession();
  const groups = useMemo(() => navGroups(access), [access]);
  const journey = journeyOf(access.company.sector);
  const { pins, toggle } = usePins(me.user.id, groups, journey !== null);
  const full = pins.length >= MAX_PINS;

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{journey ? tr('المزيد') : tr('كل الأقسام')}</h1>
          <p>
            {tr('ثبّت ما تستخدمه كثيرًا ليظهر في الشريط العلوي، حتى {n} أقسام.', { n: MAX_PINS })}
          </p>
          <p role="status">{full ? tr('الشريط ممتلئ. ألغ تثبيت قسم لتثبّت غيره.') : ''}</p>
        </div>
      </div>
      <div className="t-sections">
        {COLUMNS.map((column) => {
          const here = column.groups
            .map((id) => groups.find((g) => g.id === id))
            .filter((g) => g !== undefined);
          if (!here.length) return null;
          return (
            <section className="t-sections-col" key={column.title} aria-label={tr(column.title)}>
              <h2>{tr(column.title)}</h2>
              {here.map((g) => {
                const pinned = pins.includes(g.id);
                const label = pinned ? tr('ألغ التثبيت') : tr('ثبّت');
                return (
                  <div className="t-section" key={g.id}>
                    <div className="t-section-h">
                      <h3>{tr(g.title)}</h3>
                      <button
                        type="button"
                        className="t-btn t-btn-secondary t-pin"
                        aria-pressed={pinned}
                        aria-label={`${label} ${tr(g.title)}`}
                        disabled={!pinned && full}
                        onClick={() => toggle(g.id)}
                      >
                        {label}
                      </button>
                    </div>
                    <ul>
                      {g.screens
                        .filter((s) => !s.create)
                        .map((s) => (
                          <li key={s.id}>
                            <Link href={s.href}>{tr(s.title)}</Link>
                          </li>
                        ))}
                    </ul>
                  </div>
                );
              })}
            </section>
          );
        })}
      </div>
    </>
  );
}
