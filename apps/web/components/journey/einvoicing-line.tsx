'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { readFlag, writeFlag } from '../../lib/device-flags';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { ETA, ZATCA } from '../e-invoicing/data';
import { tr } from '../../lib/i18n';

/**
 * For a company with a road of its own: the e-invoicing warning as one small line, only once it
 * has a posted invoice, and it can be put away on this device.
 */
export function EInvoicingLine() {
  const { access } = useSession();
  const state = access.eInvoicing;
  const off = state === 'off' || state === 'test';
  const [hidden, setHidden] = useState(() => readFlag('einv-dismissed', access.companyId));
  const [posted, setPosted] = useState(false);
  const ask = off && !hidden && can(access, 'sales.invoices.view');

  useEffect(() => {
    if (!ask) return;
    let stop = false;
    api<unknown[]>('/v1/sales/invoices?status=posted&limit=1').then(
      (rows) => !stop && setPosted(Array.isArray(rows) && rows.length > 0),
      () => undefined,
    );
    return () => {
      stop = true;
    };
  }, [ask, access.companyId]);

  if (!ask || !posted) return null;
  const system = access.company.countryCode === 'EG' ? ETA : ZATCA;
  const canOpen =
    can(access, 'e_invoicing.documents.view') && access.modules.includes('e_invoicing');
  return (
    <p className="t-slim" role="status">
      <span>
        {state === 'off'
          ? tr('الفوترة الإلكترونية متوقفة: فواتيرك لا تُرسل إلى {system}.', {
              system: tr(system.name),
            })
          : tr('الفوترة الإلكترونية في وضع التجربة: فواتيرك لا تصل إلى {system} فعليًا.', {
              system: tr(system.short),
            })}
      </span>
      {canOpen ? <Link href="/settings/e-invoicing">{tr('فتح الفوترة الإلكترونية')}</Link> : null}
      <button
        type="button"
        className="t-btn t-btn-ghost t-btn-sm"
        onClick={() => {
          writeFlag('einv-dismissed', access.companyId, true);
          setHidden(true);
        }}
      >
        {tr('إخفاء')}
      </button>
    </p>
  );
}
