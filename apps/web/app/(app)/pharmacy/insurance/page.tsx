'use client';

import dynamic from 'next/dynamic';
import { useState } from 'react';
import { Dispense } from '../../../../components/pharmacy/dispense';
import { PHARM, type Insurer } from '../../../../components/pharmacy/data';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatAmount } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { PHARMACY_ERRORS } from '../../../../lib/messages/pharmacy';
import { canCompany } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

const InsurerDialog = dynamic(
  () => import('../../../../components/pharmacy/insurer-dialog').then((m) => m.InsurerDialog),
  { ssr: false },
);
const Claims = dynamic(
  () => import('../../../../components/pharmacy/claims').then((m) => m.Claims),
  { ssr: false },
);

export default function PharmacyInsurancePage() {
  const { access } = useSession();
  const writable = access.subscription.writable;
  const manage = canCompany(access, 'pharmacy.insurance.manage') && writable;
  const insurers = useLoad(() => api<Insurer[]>(`${PHARM}/insurers`), '', PHARMACY_ERRORS);
  const [editing, setEditing] = useState<Insurer | 'new' | null>(null);
  /** Counts the sales made here, so the list below reads them again. */
  const [sold, setSold] = useState(0);
  const active = insurers.data?.filter((i) => i.isActive) ?? [];

  return (
    <>
      <div className="t-ph">
        <h1>{tr('صرف التأمين')}</h1>
        {manage ? (
          <div className="t-row t-push">
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => setEditing('new')}
            >
              {tr('شركة تأمين جديدة')}
            </button>
          </div>
        ) : null}
      </div>
      {!insurers.data ? (
        <Pending error={insurers.error} retry={insurers.reload} />
      ) : (
        <>
          {insurers.data.length ? (
            <div className="t-row" aria-label={tr('شركات التأمين')}>
              {insurers.data.map((i) => (
                <button
                  type="button"
                  key={i.id}
                  className="t-btn t-btn-ghost t-btn-sm"
                  disabled={!manage}
                  onClick={() => setEditing(i)}
                >
                  {i.name} · {i.copayPercent}%
                  {i.copayMax ? ` (${tr('بحد أقصى')} ${formatAmount(i.copayMax, 2)})` : ''}
                  {i.isActive ? '' : ` · ${tr('موقوف')}`}
                </button>
              ))}
            </div>
          ) : (
            <Empty title={tr('لا توجد شركات تأمين بعد')} icon="info" />
          )}
          {active.length && writable ? (
            <Dispense insurers={active} onSold={() => setSold((n) => n + 1)} />
          ) : null}
          <Claims insurers={insurers.data} version={sold} />
        </>
      )}
      {editing ? (
        <InsurerDialog
          insurer={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            insurers.reload();
          }}
        />
      ) : null}
    </>
  );
}
