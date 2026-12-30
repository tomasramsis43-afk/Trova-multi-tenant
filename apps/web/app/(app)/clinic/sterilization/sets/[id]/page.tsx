'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import {
  BLOCKED,
  LOAD_STATUS,
  SET_STATE,
  sterileNow,
  type SetFile,
} from '../../../../../../components/clinic/cssd-data';
import { SetDialog } from '../../../../../../components/clinic/cssd-dialogs';
import { SetLabel } from '../../../../../../components/clinic/cssd-paper';
import { SetUses, UseActions } from '../../../../../../components/clinic/cssd-uses';
import { CLN, useClinicAccess } from '../../../../../../components/clinic/data';
import { Pending, StatusBadge, useLoad } from '../../../../../../components/purchases/common';
import { Alert } from '../../../../../../components/ui';
import { api } from '../../../../../../lib/api';
import { formatDate } from '../../../../../../lib/format';
import { tr } from '../../../../../../lib/i18n';
import { CLINIC_ERRORS } from '../../../../../../lib/messages/clinic';

/** One set: its contents, its label and everywhere it has been. */
export default function InstrumentSetPage() {
  const { id } = useParams<{ id: string }>();
  const { writable } = useClinicAccess();
  const file = useLoad(() => api<SetFile>(`${CLN}/cssd/sets/${id}`), id, CLINIC_ERRORS);
  const [editing, setEditing] = useState(false);
  const s = file.data;
  if (!s) return <Pending error={file.error} retry={file.reload} />;
  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{s.name}</h1>
          <p className="t-muted">
            <bdi dir="ltr">{s.code}</bdi>
            {s.place ? ` · ${s.place}` : ''}
          </p>
        </div>
        <Link className="t-btn t-btn-ghost t-push" href="/clinic/sterilization">
          {tr('رجوع')}
        </Link>
      </div>
      {s.blocked ? <Alert tone="bad" title={tr(BLOCKED[s.blocked])} /> : null}
      <div style={{ display: 'grid', gap: 16 }}>
        <section className="t-panel">
          {s.state === 'sterile' && s.blocked ? null : (
            <div className="t-panel-h">
              <StatusBadge status={s.state} of={SET_STATE} />
            </div>
          )}
          <div className="t-panel-b" style={{ display: 'grid', gap: 8 }}>
            <b>{tr('المحتويات')}</b>
            <div style={{ whiteSpace: 'pre-wrap' }}>{s.contents}</div>
            {s.sterileUntil && sterileNow(s) ? (
              <div>
                {tr('صالح حتى')} <bdi dir="ltr">{formatDate(s.sterileUntil)}</bdi>
              </div>
            ) : null}
            <div className="t-row" style={{ flexWrap: 'wrap', gap: 8 }}>
              {writable ? (
                <button
                  type="button"
                  className="t-btn t-btn-ghost"
                  onClick={() => setEditing(true)}
                >
                  {tr('تعديل')}
                </button>
              ) : null}
              <button type="button" className="t-btn t-btn-ghost" onClick={() => window.print()}>
                {tr('طباعة ملصق الطقم')}
              </button>
            </div>
          </div>
        </section>
        {s.uses.length ? (
          <section className="t-panel" aria-labelledby="h-uses">
            <div className="t-panel-h">
              <h2 id="h-uses">{tr('أين استُخدم')}</h2>
            </div>
            <SetUses
              uses={s.uses}
              close={
                writable
                  ? (u) => (
                      <UseActions
                        useId={u.id}
                        failed={u.failed}
                        mayUse
                        mayReturn
                        onDone={file.reload}
                      />
                    )
                  : undefined
              }
            />
          </section>
        ) : null}
        {s.loads.length ? (
          <section className="t-panel" aria-labelledby="h-loads">
            <div className="t-panel-h">
              <h2 id="h-loads">{tr('دورات التعقيم')}</h2>
            </div>
            <ul className="t-rows">
              {s.loads.map((l) => (
                <li key={l.id}>
                  <span className="t-grow">
                    <Link href={`/clinic/sterilization/loads/${l.id}`}>
                      {l.sterilizer} · {tr('دورة {n}', { n: l.cycleNo })}
                    </Link>
                    <small>
                      <bdi dir="ltr">{formatDate(l.date)}</bdi> · {l.programme}
                    </small>
                  </span>
                  <StatusBadge status={l.status} of={LOAD_STATUS} />
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
      <SetLabel set={s} />
      {editing ? (
        <SetDialog
          set={s}
          onClose={() => setEditing(false)}
          onDone={() => {
            setEditing(false);
            file.reload();
          }}
        />
      ) : null}
    </>
  );
}
