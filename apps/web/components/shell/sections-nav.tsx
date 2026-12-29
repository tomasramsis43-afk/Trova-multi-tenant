'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { activeTab, journeyOf } from '../../lib/journey';
import { groupOfPath, journeyTabs, navGroups, type GroupId, type NavGroup } from '../../lib/nav';
import { usePins } from '../../lib/pins';
import { useSession } from '../../lib/session';
import { Icon } from '../icon';
import { tr } from '../../lib/i18n';

/** More pins than this do not fit beside the rest of the bar: they get a row of their own. */
const ONE_ROW = 5;

function Badge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <>
      <span className="t-count" aria-hidden="true">
        {count > 99 ? '99+' : count}
      </span>
      <span className="t-sr">{tr('{n} بانتظارك', { n: count })}</span>
    </>
  );
}

/**
 * The pills of the top bar (owner's decision, docs/DESIGN_SYSTEM.md section 5): today,
 * the pinned sections and all sections. A section opens its panel under the bar.
 */
export function SectionsNav({ badges = {} }: { badges?: Partial<Record<GroupId, number>> }) {
  const { me, access } = useSession();
  const path = usePathname();
  const groups = useMemo(() => navGroups(access), [access]);
  const journey = journeyOf(access.company.sector);
  const { pins } = usePins(me.user.id, groups, journey !== null);
  const current = groupOfPath(path);
  const [open, setOpen] = useState<GroupId | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  // Close the panel when the page changes.
  useEffect(() => setOpen(null), [path]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') setOpen(null);
      if (e.altKey && /^\d$/.test(e.key)) {
        const g = groups.find((x) => x.digit === e.key);
        if (g) {
          e.preventDefault();
          setOpen((v) => (g.id === 'home' || v === g.id ? null : g.id));
        }
        return;
      }
      if (e.key === 'Escape') {
        // The focus must not be lost with the panel: give it back to the section's pill.
        if (ref.current?.querySelector('.t-navpanel')?.contains(document.activeElement)) {
          ref.current.querySelector<HTMLElement>('[aria-expanded="true"]')?.focus();
        }
        setOpen(null);
      }
    }
    function onDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(null);
    }
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
  }, [groups]);

  const panel = open ? groups.find((g) => g.id === open) : null;

  // Alt + digit works further down the page too: bring the panel into view.
  useEffect(() => {
    if (open) ref.current?.querySelector('.t-navpanel')?.scrollIntoView?.({ block: 'nearest' });
  }, [open]);

  const pinned = pins.map((id) => groups.find((g) => g.id === id)!);
  // A company with a road shows its five tabs until the user pins sections of their own.
  const tabs = journey && !pins.length ? journeyTabs(access) : null;
  const tab = tabs ? activeTab(path, tabs) : null;
  const elsewhere = current !== null && current !== 'home' && current !== 'account';
  const others = groups.reduce(
    (sum, g) => sum + (pins.includes(g.id) ? 0 : (badges[g.id] ?? 0)),
    0,
  );

  return (
    <div className={`t-navwrap${pins.length > ONE_ROW ? ' is-many' : ''}`} ref={ref}>
      <nav className="t-nav" aria-label={tr('التنقل الرئيسي')} data-tour="dock">
        {tabs ? (
          tabs.map((t) => (
            <Link
              key={t.href}
              className="t-pill t-pill-tab"
              href={t.href}
              aria-current={tab === t.href ? 'page' : undefined}
            >
              {tr(t.title)}
            </Link>
          ))
        ) : (
          <Link
            className="t-pill t-pill-home"
            href="/"
            aria-current={path === '/' ? 'page' : undefined}
          >
            {tr('اليوم')}
          </Link>
        )}
        {pinned.map((g, i) => (
          <button
            key={g.id}
            className="t-pill t-pill-pin"
            data-pin={i + 1}
            type="button"
            aria-expanded={open === g.id}
            aria-current={current === g.id ? 'true' : undefined}
            onClick={() => setOpen((v) => (v === g.id ? null : g.id))}
          >
            {tr(g.title)}
            <Badge count={badges[g.id] ?? 0} />
          </button>
        ))}
        <Link
          className="t-pill"
          href="/sections"
          aria-current={
            path === '/sections'
              ? 'page'
              : elsewhere && !tab && !pins.includes(current)
                ? 'true'
                : undefined
          }
        >
          {journey ? tr('المزيد') : tr('كل الأقسام')}
          <Badge count={others} />
        </Link>
      </nav>
      {panel ? <GroupPanel group={panel} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}

function GroupPanel({ group, onClose }: { group: NavGroup; onClose: () => void }) {
  const path = usePathname();
  const lists = group.screens.filter((s) => !s.create);
  const creates = group.screens.filter((s) => s.create);
  return (
    <section
      className={`t-navpanel${creates.length ? '' : ' is-single'}`}
      aria-label={tr(group.title)}
    >
      <div className="t-navpanel-h">
        <h2>{tr(group.title)}</h2>
        {group.hint ? <span className="t-muted t-navpanel-hint">{tr(group.hint)}</span> : null}
        {group.digit ? <span className="t-kbd t-push">Alt {group.digit}</span> : null}
        <button
          className={`t-btn t-btn-ghost t-btn-icon t-btn-sm${group.digit ? '' : ' t-push'}`}
          type="button"
          onClick={onClose}
          aria-label={tr('إغلاق اللوحة')}
        >
          <Icon name="close" />
        </button>
      </div>
      <nav className="t-modlinks" aria-label={tr('شاشات {group}', { group: tr(group.title) })}>
        {lists.map((s) => (
          <Link
            key={s.id}
            className="t-modlink"
            href={s.href}
            aria-current={path === s.href ? 'page' : undefined}
            onClick={onClose}
          >
            <span>{tr(s.title)}</span>
          </Link>
        ))}
      </nav>
      {creates.length ? (
        <div className="t-modside">
          <h3>{tr('إنشاء سريع')}</h3>
          <div className="t-row">
            {creates.map((s) => (
              <Link key={s.id} className="t-quick" href={s.href} onClick={onClose}>
                <Icon name="plus" size={16} />
                {tr(s.title)}
              </Link>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}
