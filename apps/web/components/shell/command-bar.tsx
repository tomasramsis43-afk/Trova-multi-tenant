'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { searchScreens, visibleScreens } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { Icon } from '../icon';

/**
 * The bar at the bottom of every screen (owner's decision, docs/DESIGN_SYSTEM.md
 * section 5). It finds screens by name, and its "+" lists what this user can create.
 */
export function CommandBar() {
  const { access } = useSession();
  const path = usePathname();
  const router = useRouter();
  const all = useMemo(() => visibleScreens(access), [access]);
  const creates = useMemo(() => all.filter((s) => s.create), [all]);
  const [open, setOpen] = useState<'search' | 'new' | null>(null);
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const zoneRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const results = useMemo(() => searchScreens(q, all), [q, all]);
  const shown = open === 'search';
  const picked = shown ? results[active] : undefined;

  useEffect(() => {
    setOpen(null);
    setQ('');
  }, [path]);

  useEffect(() => setActive(0), [q]);

  useEffect(() => {
    if (picked) document.getElementById(`cmd-${picked.id}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [picked]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        // A dialog on the screen keeps the focus; the bar is behind it.
        if (document.querySelector('[aria-modal="true"]')) return;
        e.preventDefault();
        inputRef.current?.focus();
        setOpen('search');
        return;
      }
      if (e.altKey && /^\d$/.test(e.key)) setOpen(null);
      if (e.key === 'Escape') {
        // The focus must not be lost with the menu: give it back to "+".
        if (zoneRef.current?.querySelector('.t-cmdnew')?.contains(document.activeElement)) {
          zoneRef.current.querySelector<HTMLElement>('.t-cmdplus')?.focus();
        }
        setOpen((v) => (v === 'new' ? null : v));
      }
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
  }, []);

  function close() {
    setOpen(null);
    setQ('');
    inputRef.current?.blur();
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!shown) return setOpen('search');
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive((i) => Math.max(0, Math.min(i + step, results.length - 1)));
    } else if (e.key === 'Enter') {
      if (!picked) return;
      e.preventDefault();
      close();
      router.push(picked.href);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (q) setQ('');
      else setOpen(null);
    }
  }

  return (
    <div
      className="t-cmdzone"
      ref={zoneRef}
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(null);
      }}
    >
      {/* Pressing inside the list must not take the focus from the input. */}
      <div className="t-cmdpop" hidden={!shown} onMouseDown={(e) => e.preventDefault()}>
        <div id="cmd-results" role="listbox" aria-label="الشاشات">
          {results.map((r, i) => (
            <Link
              key={r.id}
              id={`cmd-${r.id}`}
              role="option"
              tabIndex={-1}
              aria-selected={i === active}
              className="t-modlink t-cmd-item"
              href={r.href}
              onMouseEnter={() => setActive(i)}
              onClick={close}
            >
              <span>{r.title}</span>
              {r.create ? <span className="t-badge">إنشاء</span> : null}
            </Link>
          ))}
        </div>
        <p className="t-muted t-cmdempty" role="status">
          {shown && results.length === 0 ? 'لا توجد شاشة بهذا الاسم. جرّب كلمة أخرى.' : ''}
        </p>
      </div>
      {open === 'new' ? (
        <section className="t-cmdpop t-cmdnew" aria-label="إنشاء مستند جديد">
          <div className="t-navpanel-h">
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
              <Link key={s.id} className="t-quick" href={s.href} onClick={() => setOpen(null)}>
                <Icon name="plus" size={16} />
                {s.title}
              </Link>
            ))}
          </div>
        </section>
      ) : null}
      <div className="t-cmdbar" role="search" data-tour="search">
        <label className="t-sr" htmlFor="cmdq">
          ابحث عن شاشة
        </label>
        <input
          id="cmdq"
          ref={inputRef}
          placeholder="اكتب اسم الشاشة: الجرد، القيود، الرواتب…"
          title="الاختصار Ctrl K"
          autoComplete="off"
          enterKeyHint="go"
          role="combobox"
          aria-expanded={shown}
          aria-controls="cmd-results"
          aria-autocomplete="list"
          aria-keyshortcuts="Control+K Meta+K"
          aria-activedescendant={picked ? `cmd-${picked.id}` : undefined}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen('search');
          }}
          onClick={() => setOpen('search')}
          onKeyDown={onKeyDown}
        />
        {creates.length ? (
          <button
            className="t-cmdplus"
            type="button"
            aria-expanded={open === 'new'}
            aria-label="إنشاء مستند جديد"
            onClick={() => setOpen((v) => (v === 'new' ? null : 'new'))}
          >
            <Icon name="plus" size={22} />
          </button>
        ) : null}
      </div>
    </div>
  );
}
