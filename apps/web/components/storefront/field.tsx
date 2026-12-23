'use client';

import { useId, type ReactNode } from 'react';

export function Field({
  label,
  error,
  optional,
  children,
}: {
  label: string;
  error?: string;
  optional?: boolean;
  children: (props: {
    id: string;
    className: string;
    'aria-invalid'?: true;
    'aria-describedby'?: string;
  }) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="st-field">
      <label htmlFor={id}>
        {label}
        {optional && <small> (اختياري)</small>}
      </label>
      {children({
        id,
        className: 'st-input',
        'aria-invalid': error ? true : undefined,
        'aria-describedby': error ? `${id}-e` : undefined,
      })}
      {error && (
        <span id={`${id}-e`} className="st-field-error">
          {error}
        </span>
      )}
    </div>
  );
}

/** A field people never see; only scripts that fill everything write in it. */
export function Honeypot() {
  return (
    <div className="st-hp" aria-hidden="true">
      <input type="text" name="website" tabIndex={-1} autoComplete="off" />
    </div>
  );
}
