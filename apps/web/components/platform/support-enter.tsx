'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { messageFor } from '../../lib/errors';
import { formatDateTime } from '../../lib/format';
import { Alert } from '../ui';
import { usePanel } from './common';

/** Shown to Trova staff: the company can be read only while its owner allows it. */
export function SupportEnter({ companyId }: { companyId: string }) {
  const path = `/v1/platform/companies/${companyId}/support-access`;
  const { data } = usePanel<{ expiresAt: string | null }>(path);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function enter() {
    setBusy(true);
    setError(null);
    try {
      await api(path, { method: 'POST' });
      await api('/v1/session/company', { method: 'POST', body: { companyId } });
      window.location.assign('/');
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
    }
  }

  if (!data?.expiresAt) return null;
  return (
    <section className="t-panel t-panel-b">
      {error ? <Alert tone="bad" title={error} /> : null}
      <p>صاحب الشركة سمح للدعم بالاطلاع حتى {formatDateTime(data.expiresAt)}.</p>
      <button
        type="button"
        className="t-btn t-btn-secondary"
        disabled={busy}
        onClick={() => void enter()}
      >
        دخول للاطلاع فقط
      </button>
    </section>
  );
}
