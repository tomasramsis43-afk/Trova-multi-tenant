'use client';

import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { messageFor } from '../../lib/errors';
import { formatDateTime } from '../../lib/format';
import { Alert } from '../ui';
import { tr } from '../../lib/i18n';

/** The owner opens the company to Trova support for a while, or closes it. */
export function SupportAccessPanel() {
  const [until, setUntil] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stop = false;
    api<{ expiresAt?: string | null }>('/v1/support-access')
      .then((r) => !stop && setUntil(r.expiresAt ?? null))
      .catch(() => undefined);
    return () => {
      stop = true;
    };
  }, []);

  async function change(hours: number | null) {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ expiresAt: string | null }>('/v1/support-access', {
        method: hours ? 'PUT' : 'DELETE',
        ...(hours ? { body: { hours } } : {}),
      });
      setUntil(r.expiresAt);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="t-panel" aria-labelledby="support-access">
      <div className="t-panel-h">
        <h2 id="support-access">{tr('دخول دعم Trova')}</h2>
      </div>
      <div className="t-panel-b">
        {error ? <Alert tone="bad" title={error} /> : null}
        <p>
          {until
            ? tr('يمكن لدعم Trova الاطلاع على بيانات الشركة حتى {until}، دون أي تعديل.', {
                until: formatDateTime(until),
              })
            : tr(
                'دعم Trova لا يرى بيانات شركتك. اسمح له مؤقتًا إذا احتجت إلى مساعدة؛ يطّلع فقط ولا يعدّل، ولا يرى الرواتب.',
              )}
        </p>
        <div className="t-row">
          <button
            type="button"
            className="t-btn t-btn-secondary"
            disabled={busy}
            onClick={() => void change(24)}
          >
            {tr('السماح 24 ساعة')}
          </button>
          {until ? (
            <button
              type="button"
              className="t-btn t-btn-ghost"
              disabled={busy}
              onClick={() => void change(null)}
            >
              {tr('إنهاء الآن')}
            </button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
