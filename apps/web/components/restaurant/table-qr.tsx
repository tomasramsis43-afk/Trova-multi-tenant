'use client';

import QRCode from 'qrcode';
import { useState } from 'react';
import { R, useRun } from './data';
import { Alert } from '../ui';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';

/** The code a guest scans at this table. A new one stops the old print from working. */
export function TableQr({ tableId, name }: { tableId: string; name: string }) {
  const { busy, error, run } = useRun();
  const [code, setCode] = useState<{ image: string; link: string } | null>(null);

  const make = (renew: boolean) =>
    void run(async () => {
      const { token } = await api<{ token: string }>(`${R}/tables/${tableId}/qr`, {
        method: 'POST',
        body: { renew },
      });
      const link = `${window.location.origin}/menu#${token}`;
      setCode({ link, image: await QRCode.toDataURL(link, { margin: 2, width: 600 }) });
    });

  return (
    <div className="t-field">
      {error ? <Alert tone="bad" title={error} /> : null}
      {code ? (
        <>
          <img src={code.image} alt={tr('رمز قائمة الطاولة {name}', { name })} width={220} />
          <a className="t-btn t-btn-secondary" href={code.image} download={`table-${name}.png`}>
            {tr('تنزيل الصورة للطباعة')}
          </a>
          <button
            type="button"
            className="t-btn t-btn-ghost"
            disabled={busy}
            onClick={() => make(true)}
          >
            {tr('إصدار رمز جديد وإلغاء القديم')}
          </button>
        </>
      ) : (
        <button
          type="button"
          className="t-btn t-btn-secondary"
          disabled={busy}
          onClick={() => make(false)}
        >
          {tr('رمز QR لقائمة الطاولة')}
        </button>
      )}
    </div>
  );
}
