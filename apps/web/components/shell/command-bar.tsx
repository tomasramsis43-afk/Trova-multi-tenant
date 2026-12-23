'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { exampleCommands } from '../../lib/commands';
import { searchScreens, visibleScreens } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { PHONE, useMedia } from '../home/use-media';
import { Icon } from '../icon';
import { useCommands } from './use-commands';
import { tr } from '../../lib/i18n';

/**
 * The bar at the bottom of every screen (owner's decision, docs/DESIGN_SYSTEM.md
 * section 5). It finds screens by name and understands typed commands (lib/commands.ts), and
 * its "+" lists what this user can create.
 */
export function CommandBar() {
  const { access } = useSession();
  const path = usePathname();
  const router = useRouter();
  const all = useMemo(() => visibleScreens(access), [access]);
  const creates = useMemo(() => all.filter((s) => s.create), [all]);
  const [open, setOpen] = useState<'search' | 'new' | null>(null);
  const [q, setQ] = useState('');
  /** Null: the user has not moved, so the default row (if any) is the active one. */
  const [active, setActive] = useState<number | null>(null);
  const zoneRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const results = useMemo(() => searchScreens(q, all), [q, all]);
  const shown = open === 'search';
  const commands = useCommands(q, shown, access);
  const phone = useMedia(PHONE);
  const examples = useMemo(() => (q.trim() ? [] : exampleCommands(access)), [q, access]);
  const rows = [
    ...commands.options.map((o, i) => ({ id: `do-${i}`, href: o.href, example: '' })),
    ...examples.map((e, i) => ({ id: `ex-${i}`, href: '', example: e })),
    ...results.map((r) => ({ id: r.id, href: r.href, example: '' })),
  ];
  // Between several customers (or while they are searched) nothing is taken unasked.
  const index =
    active ?? (commands.status || commands.options.length ? (commands.preselect ? 0 : -1) : 0);
  const picked = shown ? rows[index] : undefined;

  useEffect(() => {
    setOpen(null);
    setQ('');
  }, [path]);

  useEffect(() => setActive(null), [q]);

  useEffect(() => {
    if (picked) document.getElementById(`cmd-${picked.id}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [picked?.id]);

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

  /** An example is typed for the user to change, never run. */
  function fill(text: string) {
    setQ(text);
    inputRef.current?.focus();
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!shown) return setOpen('search');
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive(Math.max(0, Math.min(index + step, rows.length - 1)));
    } else if (e.key === 'Enter') {
      if (!picked) return;
      e.preventDefault();
      if (picked.example) return fill(picked.example);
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
        <div id="cmd-results" role="listbox" aria-label={tr('الأوامر والشاشات')}>
          {commands.options.map((o, i) => (
            <Link
              key={`do-${i}`}
              id={`cmd-do-${i}`}
              role="option"
              tabIndex={-1}
              aria-selected={i === index}
              className="t-modlink t-cmd-item"
              href={o.href}
              onMouseEnter={() => setActive(i)}
              onClick={close}
            >
              <span className="t-cmd-text">
                <span>{o.label}</span>
                {o.hint ? <span className="t-muted">{o.hint}</span> : null}
              </span>
              <span className="t-badge">{tr('أمر')}</span>
            </Link>
          ))}
          {examples.map((e, i) => (
            <div
              key={e}
              id={`cmd-ex-${i}`}
              role="option"
              aria-selected={commands.options.length + i === index}
              className="t-modlink t-cmd-item"
              onMouseEnter={() => setActive(commands.options.length + i)}
              onClick={() => fill(e)}
            >
              <span>{e}</span>
              <span className="t-badge">{tr('مثال')}</span>
            </div>
          ))}
          {results.map((r, i) => {
            const at = commands.options.length + examples.length + i;
            return (
              <Link
                key={r.id}
                id={`cmd-${r.id}`}
                role="option"
                tabIndex={-1}
                aria-selected={at === index}
                className="t-modlink t-cmd-item"
                href={r.href}
                onMouseEnter={() => setActive(at)}
                onClick={close}
              >
                <span>{tr(r.title)}</span>
                {r.create ? <span className="t-badge">{tr('إنشاء')}</span> : null}
              </Link>
            );
          })}
        </div>
        <p className="t-muted t-cmdempty" role="status">
          {!shown
            ? ''
            : commands.status ||
              (rows.length === 0 ? tr('لا توجد شاشة بهذا الاسم. جرّب كلمة أخرى.') : '')}
        </p>
      </div>
      {open === 'new' ? (
        <section className="t-cmdpop t-cmdnew" aria-label={tr('إنشاء مستند جديد')}>
          <div className="t-navpanel-h">
            <h2>{tr('إنشاء جديد')}</h2>
            <button
              className="t-btn t-btn-ghost t-btn-icon t-btn-sm t-push"
              type="button"
              onClick={() => setOpen(null)}
              aria-label={tr('إغلاق اللوحة')}
            >
              <Icon name="close" />
            </button>
          </div>
          <div className="t-row">
            {creates.map((s) => (
              <Link key={s.id} className="t-quick" href={s.href} onClick={() => setOpen(null)}>
                <Icon name="plus" size={16} />
                {tr(s.title)}
              </Link>
            ))}
          </div>
        </section>
      ) : null}
      <div className="t-cmdbar" role="search" data-tour="search">
        <label className="t-sr" htmlFor="cmdq">
          {tr('اكتب أمرًا أو ابحث عن شاشة')}
        </label>
        <input
          id="cmdq"
          ref={inputRef}
          placeholder={phone ? tr('اكتب ما تريد') : tr('اكتب: فاتورة لمكتب الوادي، أو اسم الشاشة')}
          title={tr('الاختصار Ctrl K')}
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
            aria-label={tr('إنشاء مستند جديد')}
            onClick={() => setOpen((v) => (v === 'new' ? null : 'new'))}
          >
            <Icon name="plus" size={22} />
          </button>
        ) : null}
      </div>
    </div>
  );
}
