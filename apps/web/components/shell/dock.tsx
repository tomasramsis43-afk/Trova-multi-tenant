'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  dockGroups,
  groupOfPath,
  searchScreens,
  visibleScreens,
  type DockGroup,
  type GroupId,
} from '../../lib/nav';
import { useSession } from '../../lib/session';
import { Icon, type IconName } from '../icon';

const GROUP_ICON: Record<GroupId, IconName> = {
  home: 'home',
  restaurant: 'meal',
  pos: 'device',
  sales: 'sales',
  web: 'globe',
  purchases: 'purchases',
  inventory: 'inventory',
  manufacturing: 'factory',
  maintenance: 'wrench',
  assets: 'building',
  projects: 'board',
  people: 'badge',
  accounting: 'accounting',
  approvals: 'approvals',
  settings: 'settings',
  account: 'account',
};

/** The floating bottom dock (owner's decision, docs/DESIGN_SYSTEM.md section 5). */
export function Dock({ badges }: { badges: Partial<Record<GroupId, number>> }) {
  const { access } = useSession();
  const path = usePathname();
  const groups = useMemo(() => dockGroups(access), [access]);
  const creates = useMemo(() => visibleScreens(access).filter((s) => s.create), [access]);
  const current = groupOfPath(path);
  const [open, setOpen] = useState<GroupId | 'new' | null>(null);
  const [cmd, setCmd] = useState(false);
  const zoneRef = useRef<HTMLDivElement>(null);

  // On a narrow screen the dock scrolls: keep the current module in view.
  useEffect(() => {
    zoneRef.current
      ?.querySelector('.t-dock [aria-current]')
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [current]);

  // Close panels when the page changes.
  useEffect(() => {
    setOpen(null);
    setCmd(false);
  }, [path]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen(null);
        setCmd((v) => !v);
        return;
      }
      if (e.altKey && /^\d$/.test(e.key)) {
        const g = groups.find((x) => x.digit === e.key);
        if (g) {
          e.preventDefault();
          setOpen((v) => (g.id === 'home' ? null : v === g.id ? null : g.id));
        }
        return;
      }
      if (e.key === 'Escape') setOpen(null);
    }
    function onDown(e: MouseEvent) {
      if (zoneRef.current && !zoneRef.current.contains(e.target as Node)) setOpen(null);
    }
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
  }, [groups]);

  const panel = open && open !== 'new' ? groups.find((g) => g.id === open) : null;

  return (
    <>
      <div className="t-dockzone" ref={zoneRef}>
        {panel ? <GroupPanel group={panel} onClose={() => setOpen(null)} /> : null}
        {open === 'new' ? (
          <section
            className="t-modpanel"
            aria-label="إنشاء مستند جديد"
            style={{ gridTemplateColumns: '1fr' }}
          >
            <div className="t-modpanel-h">
              <h2>إنشاء جديد</h2>
              <button
                className="t-btn t-btn-ghost t-btn-icon t-btn-sm t-push"
                type="button"
                onClick={() => setOpen(null)}
                aria-label="إغلاق اللوحة"
              >
                <Icon name="close" />
              </button>
            </div>
            <div className="t-row">
              {creates.map((s) => (
                <Link key={s.id} className="t-quick" href={s.href}>
                  <Icon name="plus" size={16} />
                  {s.title}
                </Link>
              ))}
            </div>
          </section>
        ) : null}
        <nav className="t-dock" aria-label="التنقل الرئيسي" data-tour="dock">
          <button
            className="t-dock-search"
            data-tour="search"
            type="button"
            onClick={() => setCmd(true)}
            aria-label="بحث، الاختصار Ctrl K"
          >
            <Icon name="search" />
            <span>ابحث عن شاشة</span>
            <span className="t-kbd">Ctrl K</span>
          </button>
          <span className="t-dock-sep" aria-hidden="true" />
          {groups.map((g) => {
            const badge = badges[g.id] ?? 0;
            const inner = (
              <>
                <Icon name={GROUP_ICON[g.id]} size={20} />
                <span>{g.title}</span>
                {badge > 0 ? (
                  <>
                    <span className="t-count" aria-hidden="true">
                      {badge > 99 ? '99+' : badge}
                    </span>
                    <span className="t-sr">{`${badge} بانتظارك`}</span>
                  </>
                ) : null}
              </>
            );
            return g.id === 'home' ? (
              <Link
                key={g.id}
                className="t-dock-btn"
                href="/"
                aria-current={current === 'home' ? 'page' : undefined}
              >
                {inner}
              </Link>
            ) : (
              <button
                key={g.id}
                className="t-dock-btn"
                type="button"
                aria-expanded={open === g.id}
                aria-current={current === g.id ? 'true' : undefined}
                onClick={() => setOpen((v) => (v === g.id ? null : g.id))}
              >
                {inner}
              </button>
            );
          })}
          {creates.length ? (
            <>
              <span className="t-dock-sep" aria-hidden="true" />
              <button
                className="t-dock-plus"
                type="button"
                aria-expanded={open === 'new'}
                aria-label="إنشاء مستند جديد"
                onClick={() => setOpen((v) => (v === 'new' ? null : 'new'))}
              >
                <Icon name="plus" size={20} />
              </button>
            </>
          ) : null}
        </nav>
      </div>
      {cmd ? <CommandPalette onClose={() => setCmd(false)} /> : null}
    </>
  );
}

function GroupPanel({ group, onClose }: { group: DockGroup; onClose: () => void }) {
  const lists = group.screens.filter((s) => !s.create);
  const creates = group.screens.filter((s) => s.create);
  return (
    <section
      className="t-modpanel"
      aria-label={group.title}
      style={creates.length ? undefined : { gridTemplateColumns: '1fr' }}
    >
      <div className="t-modpanel-h">
        <h2>{group.title}</h2>
        {group.hint ? (
          <span className="t-muted" style={{ fontSize: 13 }}>
            {group.hint}
          </span>
        ) : null}
        {group.digit ? <span className="t-kbd t-push">Alt {group.digit}</span> : null}
        <button
          className={`t-btn t-btn-ghost t-btn-icon t-btn-sm${group.digit ? '' : ' t-push'}`}
          type="button"
          onClick={onClose}
          aria-label="إغلاق اللوحة"
        >
          <Icon name="close" />
        </button>
      </div>
      <nav className="t-modlinks" aria-label={`شاشات ${group.title}`}>
        {lists.map((s) => (
          <Link key={s.id} className="t-modlink" href={s.href}>
            <span>{s.title}</span>
          </Link>
        ))}
      </nav>
      {creates.length ? (
        <div className="t-modside">
          <h3>إنشاء سريع</h3>
          <div className="t-row">
            {creates.map((s) => (
              <Link key={s.id} className="t-quick" href={s.href}>
                <Icon name="plus" size={16} />
                {s.title}
              </Link>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function CommandPalette({ onClose }: { onClose: () => void }) {
  const { access } = useSession();
  const router = useRouter();
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const all = useMemo(() => visibleScreens(access), [access]);
  const results = useMemo(() => searchScreens(q, all), [q, all]);

  useEffect(() => setActive(0), [q]);

  const go = useCallback(
    (href: string) => {
      onClose();
      router.push(href);
    },
    [onClose, router],
  );

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, results.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      const r = results[active];
      if (r) go(r.href);
    } else if (e.key === 'Escape') onClose();
  }

  return (
    <div
      className="t-scrim"
      style={{ placeItems: 'start center', paddingTop: '12vh' }}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        className="t-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="بحث"
        style={{ width: 'min(600px, 100%)', overflow: 'hidden' }}
      >
        <div className="t-search" style={{ padding: 12, borderBottom: '1px solid var(--border)' }}>
          <label className="t-sr" htmlFor="cmdq">
            ابحث
          </label>
          <input
            id="cmdq"
            className="t-input"
            style={{ border: 0, boxShadow: 'none', minHeight: 44, fontSize: 16 }}
            placeholder="ابحث عن شاشة"
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-controls="cmd-results"
            aria-activedescendant={results[active] ? `cmd-${results[active].id}` : undefined}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={onKeyDown}
          />
        </div>
        <div
          id="cmd-results"
          role="listbox"
          style={{
            maxHeight: '46vh',
            overflowY: 'auto',
            padding: 6,
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
          }}
        >
          {results.map((r, i) => (
            <a
              key={r.id}
              id={`cmd-${r.id}`}
              role="option"
              aria-selected={i === active}
              data-active={i === active}
              className="t-modlink t-cmd-item"
              href={r.href}
              style={{ minHeight: 44 }}
              onMouseEnter={() => setActive(i)}
              onClick={(e) => {
                e.preventDefault();
                go(r.href);
              }}
            >
              <span>{r.title}</span>
              {r.create ? <span className="t-badge">إنشاء</span> : null}
            </a>
          ))}
          {results.length === 0 ? (
            <p className="t-muted" style={{ padding: 16, fontSize: 13 }}>
              لا توجد شاشة بهذا الاسم. جرّب كلمة أخرى.
            </p>
          ) : null}
        </div>
        <div
          className="t-panel-f"
          style={{ justifyContent: 'space-between', fontSize: 12, color: 'var(--muted)' }}
        >
          <span>Enter للفتح، Esc للإغلاق</span>
          <button className="t-btn t-btn-secondary t-btn-sm" type="button" onClick={onClose}>
            إغلاق
          </button>
        </div>
      </div>
    </div>
  );
}
