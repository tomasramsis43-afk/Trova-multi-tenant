'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDate, formatDateTime } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { errorText } from '../purchases/common';
import { Alert } from '../ui';
import { type SetUse } from './cssd-data';
import { CLN } from './data';
import { FormDialog } from './form-dialog';

/**
 * Closing a set that is out: opened and used, or back unopened. One whose load has failed is
 * written as opened only through the dialog, which opens an incident.
 */
export function UseActions({
  useId,
  failed,
  mayUse,
  mayReturn,
  onDone,
}: {
  useId: string;
  failed: boolean;
  mayUse: boolean;
  mayReturn: boolean;
  onDone: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function send(what: 'used' | 'return') {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/cssd/uses/${useId}/${what}`, { method: 'POST', body: {} });
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
    onDone();
    setBusy(false);
  }
  return (
    <span className="t-row" style={{ flexWrap: 'wrap', gap: 8 }}>
      {error ? <Alert tone="bad" title={error} /> : null}
      {mayUse ? (
        <button
          type="button"
          className="t-btn t-btn-secondary"
          disabled={busy}
          onClick={() => (failed ? setAsking(true) : void send('used'))}
        >
          {failed ? tr('فُتح فعلًا رغم السحب') : tr('فُتح واستُخدم')}
        </button>
      ) : null}
      {mayReturn ? (
        <button
          type="button"
          className="t-btn t-btn-ghost"
          disabled={busy}
          onClick={() => void send('return')}
        >
          {tr('أُعيد دون فتح')}
        </button>
      ) : null}
      {asking ? (
        <FormDialog
          title={tr('تسجيل فتح طقم مسحوب')}
          path={`${CLN}/cssd/uses/${useId}/used`}
          ready
          body={() => ({ exposure: true })}
          onClose={() => setAsking(false)}
          onDone={() => {
            setAsking(false);
            onDone();
          }}
        >
          <Alert
            tone="bad"
            title={tr('سجّل ذلك فقط إن فُتح الطقم على مريض. يُفتح بلاغ حادثة للجودة.')}
          />
        </FormDialog>
      ) : null}
    </span>
  );
}

/** Where sets went: the operation and its patient, or the ward. */
export function SetUses({
  uses,
  close,
}: {
  uses: SetUse[];
  /** Given where the open ones may be closed. */
  close?: (use: SetUse) => React.ReactNode;
}) {
  return (
    <ul className="t-rows">
      {uses.map((u) => (
        <li key={u.id} style={{ flexWrap: 'wrap' }}>
          <span className="t-grow">
            <b>
              <Link href={`/clinic/sterilization/sets/${u.setId}`}>
                <bdi dir="ltr">{u.set}</bdi>
              </Link>{' '}
              ·{' '}
              {u.operation ? (
                <>
                  <bdi>{u.operation.patient}</bdi> · <bdi dir="ltr">{u.operation.fileNo}</bdi>
                  {u.operation.name ? ` · ${u.operation.name}` : ''}
                </>
              ) : (
                u.ward
              )}
            </b>
            <small>
              {u.operation ? (
                <>
                  <bdi dir="ltr">{formatDate(u.operation.date)}</bdi> ·{' '}
                </>
              ) : null}
              {tr('دورة {n}', { n: u.cycle })} · {tr('صرفه')} <bdi>{u.issuedBy}</bdi>{' '}
              <bdi dir="ltr">{formatDateTime(u.issuedAt)}</bdi>
              {u.usedAt ? ` · ${tr('استُخدم')}` : u.returnedUnused ? ` · ${tr('أُعيد دون فتح')}` : ''}
              {u.failed ? ` · ${tr('من دورة فاشلة')}` : ''}
            </small>
          </span>
          {close && u.open && !u.usedAt ? close(u) : null}
        </li>
      ))}
    </ul>
  );
}
