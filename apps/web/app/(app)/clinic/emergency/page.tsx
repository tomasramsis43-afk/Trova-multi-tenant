'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { CollectDialog } from '../../../../components/clinic/collect-dialog';
import {
  CLN,
  GENDER,
  ageOf,
  useClinicAccess,
  type Emergency,
} from '../../../../components/clinic/data';
import {
  arrange,
  CASE_STATUS,
  countOf,
  duration,
  FILTERS,
  isOpen,
  LEVEL_KEYS,
  levelCounts,
  LEVELS,
  OUTCOME,
  overdue,
  waited,
  type Filter,
  type Level,
} from '../../../../components/clinic/emergency-board';
import {
  AssignDialog,
  CancelDialog,
  CaseDialog,
  CloseDialog,
  EditCaseDialog,
  RegisterDialog,
  TriageDialog,
  WristbandDialog,
  type CaseAction,
} from '../../../../components/clinic/emergency-dialogs';
import { LevelBadge } from '../../../../components/clinic/emergency-parts';
import { TestsFeeDialog } from '../../../../components/clinic/tests-fee-dialog';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { Alert, Empty, Field } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDateTime } from '../../../../lib/format';
import { today } from '../../../../lib/ledger';
import { CLINIC_ERRORS } from '../../../../lib/messages/clinic';
import { tr } from '../../../../lib/i18n';

const REFRESH_MS = 30_000;

type Open =
  | { kind: 'register' }
  | { kind: 'case'; id: string }
  | { kind: Exclude<CaseAction, 'edit'>; row: Emergency }
  | { kind: 'edit'; row: Parameters<typeof EditCaseDialog>[0]['file'] }
  | null;

export default function ClinicEmergencyPage() {
  const { may, writable } = useClinicAccess();
  const asked = useSearchParams().get('case');
  const [tab, setTab] = useState<'open' | 'closed'>('open');
  const [open, setOpen] = useState<Open>(asked ? { kind: 'case', id: asked } : null);
  /** Bumped after every change, so that both lists load again. */
  const [changes, setChanges] = useState(0);
  const manage = writable && may('emergency.manage');
  const changed = () => setChanges((n) => n + 1);
  const close = () => setOpen(null);
  const saved = () => {
    close();
    changed();
  };
  const act = (kind: CaseAction, row: Emergency) => setOpen({ kind, row } as Exclude<Open, null>);

  return (
    <>
      <div className="t-ph">
        <h1>{tr('الطوارئ')}</h1>
        {manage ? (
          <div className="t-row t-push">
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={() => setOpen({ kind: 'register' })}
            >
              {tr('تسجيل حالة')}
            </button>
          </div>
        ) : null}
      </div>
      <div className="t-seg" role="group" aria-label={tr('القائمة')} style={{ marginBottom: 12 }}>
        <button type="button" aria-pressed={tab === 'open'} onClick={() => setTab('open')}>
          {tr('الحالات الحالية')}
        </button>
        <button type="button" aria-pressed={tab === 'closed'} onClick={() => setTab('closed')}>
          {tr('الحالات المغلقة')}
        </button>
      </div>
      {tab === 'open' ? (
        <Board changes={changes} onAct={act} onOpen={(id) => setOpen({ kind: 'case', id })} />
      ) : (
        <Closed changes={changes} onAct={act} onOpen={(id) => setOpen({ kind: 'case', id })} />
      )}
      {open?.kind === 'register' ? <RegisterDialog onClose={close} onSaved={saved} /> : null}
      {open?.kind === 'case' ? (
        <CaseDialog id={open.id} onClose={close} onAction={act} onChanged={changed} />
      ) : null}
      {open?.kind === 'triage' ? (
        <TriageDialog row={open.row} onClose={close} onSaved={saved} />
      ) : null}
      {open?.kind === 'assign' ? (
        <AssignDialog row={open.row} onClose={close} onSaved={saved} />
      ) : null}
      {open?.kind === 'edit' ? (
        <EditCaseDialog file={open.row} onClose={close} onSaved={saved} />
      ) : null}
      {open?.kind === 'close' ? (
        <CloseDialog row={open.row} onClose={close} onSaved={saved} />
      ) : null}
      {open?.kind === 'cancel' ? (
        <CancelDialog row={open.row} onClose={close} onSaved={saved} />
      ) : null}
      {open?.kind === 'label' ? <WristbandDialog row={open.row} onClose={close} /> : null}
      {open?.kind === 'fee' ? (
        <CollectDialog appointmentId={open.row.bookingId!} onClose={close} onSaved={saved} />
      ) : null}
      {open?.kind === 'tests' ? (
        <TestsFeeDialog appointmentId={open.row.bookingId!} onClose={close} onSaved={saved} />
      ) : null}
    </>
  );
}

interface ListProps {
  onAct: (action: CaseAction, row: Emergency) => void;
  onOpen: (id: string) => void;
}

function Board({ changes, onAct, onOpen }: ListProps & { changes: number }) {
  const list = useLoad(
    async () => ({
      at: Date.now(),
      rows: await api<Emergency[]>(`${CLN}/emergencies?scope=open`),
    }),
    String(changes),
    CLINIC_ERRORS,
  );
  const [filter, setFilter] = useState<Filter>('all');
  const { reload } = list;
  // Fresh while someone can see it, and at once when they come back to it.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') reload();
    };
    const timer = setInterval(refresh, REFRESH_MS);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [reload]);

  if (!list.data) return <Pending error={list.error} retry={list.reload} />;
  const { rows, at } = list.data;
  const counts = levelCounts(rows);
  const shown = arrange(rows, filter);
  return (
    <>
      {list.error ? <Alert tone="bad" title={list.error} /> : null}
      <section className="t-panel" aria-label={tr('الحالات حسب المستوى')}>
        <div className="t-panel-b t-row" style={{ flexWrap: 'wrap', columnGap: 16, rowGap: 8 }}>
          {LEVEL_KEYS.map((l) => (
            <span key={l} className={`t-badge ${LEVELS[l].tone}`}>
              {l} · {tr(LEVELS[l].name)}: <bdi>{counts[l]}</bdi>
            </span>
          ))}
        </div>
      </section>
      <div className="t-seg" role="group" aria-label={tr('تصفية')} style={{ margin: '12px 0' }}>
        {(Object.keys(FILTERS) as Filter[]).map((f) => (
          <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {tr(FILTERS[f])} <bdi>({countOf(rows, f)})</bdi>
          </button>
        ))}
      </div>
      <Table rows={shown} now={at} onAct={onAct} onOpen={onOpen} />
    </>
  );
}

function Closed({ changes, onAct, onOpen }: ListProps & { changes: number }) {
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [unpaid, setUnpaid] = useState(false);
  const list = useLoad(
    async () => ({
      key: `${from}:${to}`,
      at: Date.now(),
      rows: await api<Emergency[]>(`${CLN}/emergencies?from=${from}&to=${to}`),
    }),
    `${from}:${to}:${changes}`,
    CLINIC_ERRORS,
  );
  const current = list.data?.key === `${from}:${to}` ? list.data : null;
  return (
    <>
      <div className="t-row" style={{ flexWrap: 'wrap', alignItems: 'end', marginBottom: 12 }}>
        <Field
          label={tr('من')}
          type="date"
          value={from}
          onChange={(e) => e.target.value && setFrom(e.target.value)}
        />
        <Field
          label={tr('إلى')}
          type="date"
          value={to}
          onChange={(e) => e.target.value && setTo(e.target.value)}
        />
        <label className="t-check">
          <input type="checkbox" checked={unpaid} onChange={(e) => setUnpaid(e.target.checked)} />
          {tr('غير المحصَّلة فقط')}
        </label>
      </div>
      {list.error ? <Alert tone="bad" title={list.error} /> : null}
      {current ? (
        <Table
          rows={unpaid ? arrange(current.rows, 'due') : current.rows}
          now={current.at}
          onAct={onAct}
          onOpen={onOpen}
        />
      ) : list.error ? null : (
        <Pending error={null} retry={list.reload} />
      )}
    </>
  );
}

function Table({ rows, now, onAct, onOpen }: ListProps & { rows: Emergency[]; now: number }) {
  const { may, writable } = useClinicAccess();
  const manage = writable && may('emergency.manage');
  const triages = manage && (may('nursing.write') || may('records.write'));
  const collects = writable && may('billing.collect');

  const button = (text: string, onClick: () => void, tone = 'ghost') => (
    <button type="button" className={`t-btn t-btn-${tone} t-btn-sm`} onClick={onClick}>
      {text}
    </button>
  );

  return (
    <section className="t-panel">
      {rows.length ? (
        <div className="t-tablewrap">
          <table className="t-table t-cardlist">
            <thead>
              <tr>
                <th>{tr('المستوى')}</th>
                <th>{tr('المريض')}</th>
                <th>{tr('الانتظار')}</th>
                <th>{tr('الطبيب')}</th>
                <th>{tr('الحالة')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const age = ageOf(r.patient.birthDate, r.createdAt.slice(0, 10));
                return (
                  <tr key={r.id}>
                    <td data-label={tr('المستوى')}>
                      <LevelBadge level={r.level} />
                    </td>
                    <td data-label={tr('المريض')} className="c-title">
                      <button type="button" className="t-linkbtn" onClick={() => onOpen(r.id)}>
                        {r.patient.name}
                      </button>{' '}
                      <span className="t-muted">
                        <bdi>{r.patient.fileNo}</bdi>
                        {r.patient.gender ? ` · ${tr(GENDER[r.patient.gender])}` : ''}
                        {age === null ? '' : ` · ${tr('العمر {n}', { n: age })}`}
                        {' · '}
                        {tr('حالة رقم {n}', { n: r.caseNo })}
                        {r.complaint ? ` · ${r.complaint}` : ''}
                      </span>{' '}
                      {r.patient.hasAllergy ? (
                        <span className="t-badge is-bad">{tr('لديه حساسية')}</span>
                      ) : null}
                    </td>
                    <td data-label={tr('الانتظار')}>
                      <span>{duration(waited(r, now))}</span>{' '}
                      {r.status === 'waiting' && r.level !== null ? (
                        <span className="t-muted">
                          {LEVELS[r.level as Level].target
                            ? tr('المستهدف {n} دقيقة', { n: LEVELS[r.level as Level].target })
                            : tr('المستهدف: فورًا')}
                        </span>
                      ) : null}{' '}
                      {overdue(r, now) ? (
                        <span className="t-badge is-bad">{tr('تجاوز المستهدف')}</span>
                      ) : null}
                    </td>
                    <td data-label={tr('الطبيب')}>{r.doctor?.name ?? '—'}</td>
                    <td data-label={tr('الحالة')}>
                      {r.outcome ? (
                        <span className="t-badge is-ok">{tr(OUTCOME[r.outcome])}</span>
                      ) : (
                        <span className={`t-badge ${CASE_STATUS[r.status].tone}`}>
                          {tr(CASE_STATUS[r.status].text)}
                        </span>
                      )}{' '}
                      {r.closedAt ? (
                        <span className="t-muted">
                          <bdi>{formatDateTime(r.closedAt)}</bdi>
                        </span>
                      ) : null}{' '}
                      {r.feeDue || r.testsDue ? (
                        <span className="t-badge is-warn">{tr('مستحقات لم تُحصَّل')}</span>
                      ) : null}
                    </td>
                    <td>
                      <div className="t-row" style={{ flexWrap: 'wrap' }}>
                        {triages && isOpen(r)
                          ? button(
                              tr('فرز'),
                              () => onAct('triage', r),
                              r.level === null ? 'secondary' : 'ghost',
                            )
                          : null}
                        {manage && r.status === 'waiting'
                          ? button(tr('تعيين طبيب'), () => onAct('assign', r), 'secondary')
                          : null}
                        {r.status === 'treating' && may('records.view') ? (
                          <Link
                            className="t-btn t-btn-secondary t-btn-sm"
                            href={`/clinic/visits/${r.bookingId}`}
                          >
                            {tr('الكشف')}
                          </Link>
                        ) : null}
                        {manage && r.status === 'treating'
                          ? button(tr('إنهاء الحالة'), () => onAct('close', r))
                          : null}
                        {collects && r.feeDue
                          ? button(tr('تحصيل الكشف'), () => onAct('fee', r))
                          : null}
                        {collects && r.testsDue
                          ? button(tr('تحصيل الفحوص والخدمات'), () => onAct('tests', r))
                          : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty title={tr('لا توجد حالات')} icon="info" />
      )}
    </section>
  );
}
