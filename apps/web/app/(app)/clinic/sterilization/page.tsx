'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  BLOCKED,
  LOAD_STATUS,
  SET_STATE,
  sterileNow,
  type LoadRow,
  type SetRow,
  type Sterilizer,
} from '../../../../components/clinic/cssd-data';
import {
  IssueDialog,
  LoadDialog,
  SetDialog,
  SterilizerDialog,
} from '../../../../components/clinic/cssd-dialogs';
import { UseActions } from '../../../../components/clinic/cssd-uses';
import { CLN, useClinicAccess } from '../../../../components/clinic/data';
import { errorText, Pending, StatusBadge, useLoad } from '../../../../components/purchases/common';
import { Alert, Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { CLINIC_ERRORS } from '../../../../lib/messages/clinic';

const TABS = { sets: 'أطقم الأدوات', loads: 'دورات التعقيم', sterilizers: 'الأجهزة' } as const;
type Tab = keyof typeof TABS;
/** The next step of a set on its way back to the shelf. */
const NEXT: Partial<Record<SetRow['state'], { to: string; label: string }>> = {
  used: { to: 'dirty', label: 'استلام متسخ' },
  dirty: { to: 'washed', label: 'تم الغسل' },
  washed: { to: 'packed', label: 'تم التغليف' },
};

/** Central sterilization: sets, loads and sterilizers. */
export default function SterilizationPage() {
  const { writable } = useClinicAccess();
  const [tab, setTab] = useState<Tab>('sets');
  const sets = useLoad(() => api<SetRow[]>(`${CLN}/cssd/sets`), tab, CLINIC_ERRORS);
  const loads = useLoad(() => api<LoadRow[]>(`${CLN}/cssd/loads`), tab, CLINIC_ERRORS);
  const machines = useLoad(() => api<Sterilizer[]>(`${CLN}/cssd/sterilizers`), tab, CLINIC_ERRORS);
  const [dialog, setDialog] = useState<
    | { kind: 'set'; set?: SetRow }
    | { kind: 'issue'; set: SetRow }
    | { kind: 'sterilizer'; sterilizer?: Sterilizer }
    | { kind: 'load' }
    | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const done = () => {
    setDialog(null);
    sets.reload();
    loads.reload();
    machines.reload();
  };
  const close = () => setDialog(null);
  async function step(id: string, to: string) {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/cssd/sets/${id}/step`, { method: 'POST', body: { to } });
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
    sets.reload();
    setBusy(false);
  }
  const add = {
    sets: { label: tr('طقم أدوات جديد'), open: () => setDialog({ kind: 'set' }) },
    loads: { label: tr('دورة تعقيم جديدة'), open: () => setDialog({ kind: 'load' }) },
    sterilizers: { label: tr('جهاز تعقيم جديد'), open: () => setDialog({ kind: 'sterilizer' }) },
  }[tab];

  return (
    <>
      <div className="t-ph">
        <h1>{tr('التعقيم المركزي')}</h1>
        {writable ? (
          <button type="button" className="t-btn t-btn-primary t-push" onClick={add.open}>
            {add.label}
          </button>
        ) : null}
      </div>
      <div className="t-row" role="tablist" style={{ flexWrap: 'wrap', gap: 8 }}>
        {(Object.keys(TABS) as Tab[]).map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            className={`t-btn ${tab === k ? 't-btn-primary' : 't-btn-ghost'}`}
            onClick={() => setTab(k)}
          >
            {tr(TABS[k])}
          </button>
        ))}
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}

      {tab === 'sets' ? (
        !sets.data ? (
          <Pending error={sets.error} retry={sets.reload} />
        ) : (
          <section className="t-panel">
            {sets.data.length ? (
              <ul className="t-rows">
                {sets.data.map((s) => {
                  const next = NEXT[s.state];
                  return (
                    <li key={s.id} style={{ flexWrap: 'wrap' }}>
                      <span className="t-grow">
                        <Link href={`/clinic/sterilization/sets/${s.id}`}>
                          <bdi dir="ltr">{s.code}</bdi> · {s.name}
                        </Link>
                        <small>
                          {s.place}
                          {s.sterileUntil && sterileNow(s) ? (
                            <>
                              {' '}
                              · {tr('صالح حتى')} <bdi dir="ltr">{formatDate(s.sterileUntil)}</bdi>
                            </>
                          ) : null}
                          {s.isActive ? '' : ` · ${tr('موقوف')}`}
                        </small>
                        {s.use ? (
                          <small>
                            {s.use.ward ?? (
                              <>
                                <bdi>{s.use.patient}</bdi> · <bdi dir="ltr">{s.use.fileNo}</bdi>
                              </>
                            )}
                          </small>
                        ) : null}
                      </span>
                      {s.state === 'sterile' && s.blocked ? null : (
                        <StatusBadge status={s.state} of={SET_STATE} />
                      )}
                      {s.blocked ? (
                        <span className="t-badge is-bad">{tr(BLOCKED[s.blocked])}</span>
                      ) : null}
                      {writable && s.use ? (
                        <UseActions
                          useId={s.use.id}
                          failed={s.blocked === 'LOAD_FAILED'}
                          mayUse
                          mayReturn
                          onDone={sets.reload}
                        />
                      ) : null}
                      {writable && s.isActive ? (
                        <span className="t-row" style={{ flexWrap: 'wrap', gap: 8 }}>
                          {next ? (
                            <button
                              type="button"
                              className="t-btn t-btn-secondary"
                              disabled={busy}
                              onClick={() => void step(s.id, next.to)}
                            >
                              {tr(next.label)}
                            </button>
                          ) : null}
                          {s.state === 'sterile' && !s.blocked ? (
                            <button
                              type="button"
                              className="t-btn t-btn-secondary"
                              onClick={() => setDialog({ kind: 'issue', set: s })}
                            >
                              {tr('صرف')}
                            </button>
                          ) : null}
                          {s.state === 'sterile' ? (
                            <button
                              type="button"
                              className="t-btn t-btn-ghost"
                              disabled={busy}
                              onClick={() => void step(s.id, 'dirty')}
                            >
                              {tr('إعادة للمعالجة')}
                            </button>
                          ) : null}
                        </span>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <Empty title={tr('لا توجد أطقم')} icon="info" />
            )}
          </section>
        )
      ) : null}

      {tab === 'loads' ? (
        !loads.data ? (
          <Pending error={loads.error} retry={loads.reload} />
        ) : (
          <section className="t-panel">
            {loads.data.length ? (
              <ul className="t-rows">
                {loads.data.map((l) => (
                  <li key={l.id}>
                    <span className="t-grow">
                      <Link href={`/clinic/sterilization/loads/${l.id}`}>
                        {l.sterilizer} · {tr('دورة {n}', { n: l.cycleNo })}
                      </Link>
                      <small>
                        <bdi dir="ltr">{formatDate(l.date)}</bdi> · {l.programme}
                        {l.biologicalRequired && l.biologicalPass === null && l.status !== 'failed'
                          ? ` · ${tr(BLOCKED.BIOLOGICAL_PENDING)}`
                          : ''}
                      </small>
                    </span>
                    <StatusBadge status={l.status} of={LOAD_STATUS} />
                  </li>
                ))}
              </ul>
            ) : (
              <Empty title={tr('لا توجد دورات')} icon="info" />
            )}
          </section>
        )
      ) : null}

      {tab === 'sterilizers' ? (
        !machines.data ? (
          <Pending error={machines.error} retry={machines.reload} />
        ) : (
          <section className="t-panel">
            {machines.data.length ? (
              <ul className="t-rows">
                {machines.data.map((m) => (
                  <li key={m.id}>
                    <span className="t-grow">
                      <b>{m.name}</b>
                      <small>
                        {m.place}
                        {m.biologicalRequired ? ` · ${tr('يشترط المؤشر الحيوي')}` : ''}
                      </small>
                    </span>
                    {m.isActive ? null : (
                      <span className="t-badge is-bad">{tr('خارج الخدمة')}</span>
                    )}
                    {writable ? (
                      <button
                        type="button"
                        className="t-btn t-btn-ghost"
                        onClick={() => setDialog({ kind: 'sterilizer', sterilizer: m })}
                      >
                        {tr('تعديل')}
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <Empty title={tr('لا توجد أجهزة تعقيم')} icon="info" />
            )}
          </section>
        )
      ) : null}

      {dialog?.kind === 'set' ? <SetDialog set={dialog.set} onClose={close} onDone={done} /> : null}
      {dialog?.kind === 'issue' ? (
        <IssueDialog set={dialog.set} onClose={close} onDone={done} />
      ) : null}
      {dialog?.kind === 'sterilizer' ? (
        <SterilizerDialog sterilizer={dialog.sterilizer} onClose={close} onDone={done} />
      ) : null}
      {dialog?.kind === 'load' ? (
        <LoadDialog
          sterilizers={machines.data ?? []}
          packed={(sets.data ?? []).filter((s) => s.state === 'packed' && s.isActive)}
          onClose={close}
          onDone={done}
        />
      ) : null}
    </>
  );
}
