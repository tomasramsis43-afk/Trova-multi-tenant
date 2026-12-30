'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { suits } from '../../lib/sector-screens';
import { useSession } from '../../lib/session';
import { errorText, Pending, useLoad } from '../purchases/common';
import { Alert, SelectField } from '../ui';
import { BLOCKED, type OperationSet, type SetRow } from './cssd-data';
import { UseActions } from './cssd-uses';
import { CLN, orAbsent, useClinicAccess } from './data';

/** The instrument sets of an operation, on its page with the safety checklist. */
export function OperationSets({ operationId, live }: { operationId: string; live: boolean }) {
  const { access } = useSession();
  return suits('clinic-sterilization', access) ? (
    <Panel operationId={operationId} live={live} />
  ) : null;
}

function Panel({ operationId, live }: { operationId: string; live: boolean }) {
  const { may, writable } = useClinicAccess();
  const manage = may('sterilization.manage') && writable;
  const uses = (manage || may('records.write') || may('nursing.write')) && writable;
  const load = useLoad(
    () => orAbsent(api<OperationSet[]>(`${CLN}/operations/${operationId}/sets`)),
    operationId,
    CLINIC_ERRORS,
  );
  const sets = useLoad(
    () => (manage && live ? api<SetRow[]>(`${CLN}/cssd/sets`) : Promise.resolve([])),
    `${operationId}:${manage}:${live}`,
    CLINIC_ERRORS,
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A server without sterilization has no such route: the page stays as it was.
  if (load.data === 'absent' || (!load.data && !load.error)) return null;
  // Any other failure is said: an empty place would read as «no sets».
  if (!load.data || load.error) {
    return (
      <section className="t-panel" aria-labelledby="h-sets">
        <div className="t-panel-h">
          <h2 id="h-sets">{tr('أطقم الأدوات')}</h2>
        </div>
        <div className="t-panel-b">
          <Pending error={load.error} retry={load.reload} />
        </div>
      </section>
    );
  }
  const reload = () => {
    load.reload();
    sets.reload();
  };
  const free = (sets.data ?? []).filter((s) => s.state === 'sterile' && s.isActive && !s.blocked);

  async function send(path: string, body: object = {}) {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/cssd/${path}`, { method: 'POST', body });
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
    reload();
    setBusy(false);
  }

  return (
    <section className="t-panel" aria-labelledby="h-sets">
      <div className="t-panel-h">
        <h2 id="h-sets">{tr('أطقم الأدوات')}</h2>
      </div>
      <div className="t-panel-b" style={{ display: 'grid', gap: 8 }}>
        {error ? <Alert tone="bad" title={error} /> : null}
        {load.data.length ? (
          <ul className="t-rows">
            {load.data.map((u) => (
              <li key={u.id} style={{ flexWrap: 'wrap' }}>
                <span className="t-grow">
                  <b>
                    <bdi dir="ltr">{u.set}</bdi> · {u.name}
                  </b>
                  <small>
                    {tr('دورة {n}', { n: u.cycle })}
                    {u.usedAt
                      ? ` · ${tr('استُخدم')}`
                      : u.returnedUnused
                        ? ` · ${tr('أُعيد دون فتح')}`
                        : ''}
                  </small>
                </span>
                {u.problem || u.failed ? (
                  <span className="t-badge is-bad">
                    {tr(u.problem ? BLOCKED[u.problem] : BLOCKED.LOAD_FAILED)}
                  </span>
                ) : null}
                {u.open && !u.usedAt ? (
                  <UseActions
                    useId={u.id}
                    failed={u.failed || u.problem === 'LOAD_FAILED'}
                    mayUse={uses}
                    mayReturn={manage}
                    onDone={reload}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="t-muted">{tr('لم تُضف أطقم لهذه العملية.')}</p>
        )}
        {manage && live ? (
          <>
            {sets.error ? <Pending error={sets.error} retry={sets.reload} /> : null}
            <SelectField
              label={tr('إضافة طقم معقّم')}
              value=""
              disabled={busy}
              onChange={(e) =>
                e.target.value && void send(`sets/${e.target.value}/issue`, { operationId })
              }
            >
              <option value="">{tr('اختر')}</option>
              {free.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.code} · {s.name}
                </option>
              ))}
            </SelectField>
            <Link href="/clinic/sterilization">{tr('التعقيم المركزي')}</Link>
          </>
        ) : null}
      </div>
    </section>
  );
}
