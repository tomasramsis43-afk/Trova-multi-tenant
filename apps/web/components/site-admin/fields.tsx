'use client';

import { useId, useState, type TextareaHTMLAttributes } from 'react';
import { messageFor } from '../../lib/errors';
import { uploadImage } from './image';
import { tr } from '../../lib/i18n';

export function TextArea({
  label,
  hint,
  ...area
}: { label: string; hint?: string } & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const id = useId();
  return (
    <div className="t-field">
      <label className="t-label" htmlFor={id}>
        {label}
      </label>
      <textarea
        id={id}
        className="t-textarea"
        aria-describedby={hint ? `${id}-hint` : undefined}
        {...area}
      />
      {hint ? (
        <span id={`${id}-hint`} className="t-hint">
          {hint}
        </span>
      ) : null}
    </div>
  );
}

export function Check({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="t-check web-check-row">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>{label}</span>
    </label>
  );
}

/** A file picker that shrinks the picture and uploads it at once. */
export function UploadButton({
  endpoint,
  label,
  disabled,
  onUploaded,
}: {
  endpoint: string;
  label: string;
  disabled?: boolean;
  onUploaded: (id: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function pick(input: HTMLInputElement) {
    const file = input.files?.[0];
    // So that picking the same file again still fires.
    input.value = '';
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      onUploaded(await uploadImage(endpoint, file));
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <label className="t-btn t-btn-secondary web-file" aria-disabled={disabled || busy}>
        {busy ? <span className="t-spin" aria-hidden="true" /> : null}
        {label}
        <input
          className="t-sr"
          type="file"
          accept="image/webp,image/jpeg,image/png"
          disabled={disabled || busy}
          onChange={(e) => void pick(e.target)}
        />
      </label>
      {error ? (
        <span className="t-error" role="alert">
          {error}
        </span>
      ) : null}
    </>
  );
}

export function ImageField({
  endpoint,
  label,
  value,
  disabled,
  onChange,
}: {
  endpoint: string;
  label: string;
  value: string | null;
  disabled?: boolean;
  onChange: (id: string | null) => void;
}) {
  return (
    <div className="web-img" role="group" aria-label={label}>
      {value ? <img className="web-thumb" src={`${endpoint}/${value}`} alt={label} /> : null}
      <UploadButton
        endpoint={endpoint}
        label={value ? tr('تغيير {label}', { label }) : tr('رفع {label}', { label })}
        disabled={disabled}
        onUploaded={onChange}
      />
      {value && !disabled ? (
        <button type="button" className="t-btn t-btn-ghost" onClick={() => onChange(null)}>
          {tr('إزالة {label}', { label })}
        </button>
      ) : null}
    </div>
  );
}
