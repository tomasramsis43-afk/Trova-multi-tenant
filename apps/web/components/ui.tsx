'use client';

import { useEffect, useId, type InputHTMLAttributes, type ReactNode } from 'react';
import { Icon } from './icon';
import { tr } from '../lib/i18n';

export function Field({
  label,
  hint,
  error,
  ...input
}: {
  label: string;
  hint?: ReactNode;
  error?: string | null;
} & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errId = `${id}-err`;
  const describedBy =
    [hint ? hintId : null, error ? errId : null].filter(Boolean).join(' ') || undefined;
  return (
    <div className="t-field">
      <label className="t-label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        className="t-input"
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        {...input}
      />
      {hint ? (
        <span id={hintId} className="t-hint">
          {hint}
        </span>
      ) : null}
      {error ? (
        <span id={errId} className="t-error">
          {error}
        </span>
      ) : null}
    </div>
  );
}

export function SubmitButton({
  busy,
  children,
  className = 't-btn t-btn-primary t-btn-lg',
}: {
  busy: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <button type="submit" className={className} disabled={busy} aria-busy={busy}>
      {busy ? <span className="t-spin" aria-hidden="true" /> : null}
      {children}
    </button>
  );
}

export function Alert({
  tone,
  title,
  children,
}: {
  tone: 'bad' | 'warn' | 'info';
  title?: string;
  children?: ReactNode;
}) {
  return (
    <div className={`t-alert is-${tone}`} role={tone === 'bad' ? 'alert' : 'status'}>
      <Icon name={tone === 'info' ? 'info' : 'alert'} />
      <div>
        {title ? <b>{title}</b> : null}
        {children ? <span>{children}</span> : null}
      </div>
    </div>
  );
}

export function Empty({
  title,
  children,
  icon = 'check',
}: {
  title: string;
  children?: ReactNode;
  icon?: 'check' | 'bell' | 'info';
}) {
  return (
    <div className="t-empty">
      <span className="t-empty-ico">
        <Icon name={icon} size={22} />
      </span>
      <h3>{title}</h3>
      {children ? <p>{children}</p> : null}
    </div>
  );
}

export function Loading({ label = tr('جارٍ التحميل') }: { label?: string }) {
  return (
    <div className="t-empty" role="status" aria-live="polite">
      <span className="t-spin" aria-hidden="true" />
      <p>{label}</p>
    </div>
  );
}

export function Dialog({
  title,
  onClose,
  children,
  footer,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer: ReactNode;
  wide?: boolean;
}) {
  const titleId = useId();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="t-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className="t-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        style={wide ? { width: 'min(640px, 100%)' } : undefined}
      >
        <div className="t-dialog-b">
          <h2 id={titleId} style={{ margin: 0, fontSize: 18 }}>
            {title}
          </h2>
          {children}
        </div>
        <div className="t-dialog-f">{footer}</div>
      </div>
    </div>
  );
}

export function SelectField({
  label,
  error,
  children,
  ...select
}: {
  label: string;
  error?: string | null;
  children: ReactNode;
} & React.SelectHTMLAttributes<HTMLSelectElement>) {
  const id = useId();
  return (
    <div className="t-field">
      <label className="t-label" htmlFor={id}>
        {label}
      </label>
      <select id={id} className="t-select" aria-invalid={error ? true : undefined} {...select}>
        {children}
      </select>
      {error ? <span className="t-error">{error}</span> : null}
    </div>
  );
}
