'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { ConfirmDialog, errorText, useLoad } from '../purchases/common';
import { Alert, Field } from '../ui';
import { CLN } from './data';
import { unless404 } from './front-data';

interface Display {
  branchId: string;
  branch: string;
  createdAt: string | null;
}

/** The TV links of the call screen, one per branch. */
export function CallDisplaysPanel() {
  const list = useLoad(
    () => unless404(api<Display[]>(`${CLN}/call-displays`)),
    'call-displays',
    CLINIC_ERRORS,
  );
  // The link is shown once, right after it is made.
  const [made, setMade] = useState<{ branchId: string; url: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [ask, setAsk] = useState<{ row: Display; revoke: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(row: Display, revoke: boolean) {
    setBusy(true);
    setError(null);
    try {
      if (revoke) {
        await api(`${CLN}/call-displays/${row.branchId}`, { method: 'DELETE' });
        setMade(null);
      } else {
        const { token } = await api<{ token: string }>(`${CLN}/call-displays`, {
          method: 'POST',
          body: { branchId: row.branchId },
        });
        // After #, so the secret never reaches a server's address log.
        setMade({ branchId: row.branchId, url: `${window.location.origin}/display#${token}` });
        setCopied(false);
      }
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
    setAsk(null);
    setBusy(false);
    list.reload();
  }

  if (!list.data) return list.error ? <Alert tone="bad" title={list.error} /> : null;
  return (
    <section className="t-panel" aria-labelledby="call-displays">
      <div className="t-panel-h">
        <h2 id="call-displays">{tr('شاشة النداء')}</h2>
      </div>
      <div className="t-panel-b">
        <p className="t-muted">
          {tr(
            'رابط يُفتح على تلفزيون صالة الانتظار دون تسجيل دخول. يعرض أرقام الدور واسم الطبيب والغرفة فقط.',
          )}
        </p>
        {error ? <Alert tone="bad" title={error} /> : null}
        <ul className="t-list">
          {list.data.map((d) => (
            <li key={d.branchId} className="t-list-row" style={{ flexWrap: 'wrap' }}>
              <div>
                <b>{d.branch}</b>{' '}
                <span className="t-muted">
                  {d.createdAt
                    ? tr('الرابط يعمل منذ {date}', { date: formatDateTime(d.createdAt) })
                    : tr('لا يوجد رابط')}
                </span>
              </div>
              <div className="t-row t-push">
                <button
                  type="button"
                  className="t-btn t-btn-secondary t-btn-sm"
                  disabled={busy}
                  onClick={() =>
                    d.createdAt ? setAsk({ row: d, revoke: false }) : void run(d, false)
                  }
                >
                  {d.createdAt ? tr('رابط جديد') : tr('إنشاء الرابط')}
                </button>
                {d.createdAt ? (
                  <button
                    type="button"
                    className="t-btn t-btn-danger-quiet t-btn-sm"
                    disabled={busy}
                    onClick={() => setAsk({ row: d, revoke: true })}
                  >
                    {tr('إيقاف الرابط')}
                  </button>
                ) : null}
              </div>
              {made?.branchId === d.branchId ? (
                <div style={{ width: '100%' }}>
                  <Field
                    label={tr('رابط الشاشة')}
                    hint={tr('انسخه الآن: لن يظهر مرة أخرى.')}
                    dir="ltr"
                    readOnly
                    value={made.url}
                    onFocus={(e) => e.target.select()}
                  />
                  <button
                    type="button"
                    className="t-btn t-btn-secondary t-btn-sm"
                    onClick={() =>
                      void navigator.clipboard?.writeText(made.url).then(() => setCopied(true))
                    }
                  >
                    {copied ? tr('نُسخ') : tr('نسخ الرابط')}
                  </button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </div>
      {ask ? (
        <ConfirmDialog
          title={ask.revoke ? tr('إيقاف الرابط') : tr('رابط جديد')}
          confirm={ask.revoke ? tr('إيقاف الرابط') : tr('رابط جديد')}
          danger={ask.revoke}
          busy={busy}
          onClose={() => setAsk(null)}
          onConfirm={() => void run(ask.row, ask.revoke)}
        >
          {tr('ستتوقف الشاشة التي تعمل بالرابط الحالي لفرع {branch}.', { branch: ask.row.branch })}
        </ConfirmDialog>
      ) : null}
    </section>
  );
}
