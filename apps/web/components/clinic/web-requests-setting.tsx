'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { errorText, useLoad } from '../purchases/common';
import { Alert } from '../ui';
import { CLN } from './data';
import { unless404 } from './front-data';

const PATH = `${CLN}/appointment-requests/settings`;

/** Whether the company's website offers «طلب موعد». Off until switched on. */
export function WebRequestsSetting() {
  const saved = useLoad(
    () => unless404(api<{ webRequests: boolean }>(PATH)),
    'web-requests',
    CLINIC_ERRORS,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(webRequests: boolean) {
    setBusy(true);
    setError(null);
    try {
      await api(PATH, { method: 'PUT', body: { webRequests } });
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
    saved.reload();
    setBusy(false);
  }

  if (!saved.data) return saved.error ? <Alert tone="bad" title={saved.error} /> : null;
  return (
    <section className="t-panel" aria-labelledby="web-requests">
      <div className="t-panel-h">
        <h2 id="web-requests">{tr('طلبات المواعيد')}</h2>
      </div>
      <div className="t-panel-b">
        {error ? <Alert tone="bad" title={error} /> : null}
        <label className="t-check">
          <input
            type="checkbox"
            checked={saved.data.webRequests}
            disabled={busy}
            onChange={(e) => void save(e.target.checked)}
          />
          {tr('استقبال طلبات المواعيد من الموقع')}
        </label>
        <p className="t-muted">
          {tr('تظهر أسماء الأطباء والأقسام في موقعك، ويصل كل طلب إلى الاستقبال لتأكيده.')}
        </p>
      </div>
    </section>
  );
}
