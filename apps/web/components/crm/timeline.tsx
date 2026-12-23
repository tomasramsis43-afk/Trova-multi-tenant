'use client';

import { useId, useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { formatDate, formatDateTime } from '../../lib/format';
import { today } from '../../lib/ledger';
import { Icon } from '../icon';
import { Messages, useAction } from '../sales/common';
import { Empty, Field } from '../ui';
import {
  ACTIVITIES,
  ACTIVITY,
  dueText,
  LEADS,
  type Activity,
  type ActivityKind,
  type LeadDetail,
} from './data';
import { tr } from '../../lib/i18n';

const KINDS = Object.keys(ACTIVITY) as ActivityKind[];

/** What to do next on an opportunity, then everything already done, newest first. */
export function Timeline({
  lead,
  manage,
  onChange,
}: {
  lead: LeadDetail;
  manage: boolean;
  onChange: () => void;
}) {
  const open = lead.status === 'open';
  // A closed opportunity only takes notes.
  const [picked, setKind] = useState<ActivityKind>('call');
  const kind = open ? picked : 'note';
  const [summary, setSummary] = useState('');
  const [dueDate, setDueDate] = useState(today());
  const summaryId = useId();
  const { busy, error, run } = useAction();
  const valid = Boolean(summary.trim() && (kind === 'note' || dueDate));

  const todo = lead.activities
    .filter((a) => !a.doneAt)
    .sort((a, b) => a.dueDate!.localeCompare(b.dueDate!));
  const done = lead.activities
    .filter((a) => a.doneAt)
    .sort((a, b) => b.doneAt!.localeCompare(a.doneAt!));

  async function send(fn: () => Promise<void>) {
    if (await run(fn)) onChange();
  }
  function add(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    void send(async () => {
      const body = { kind, summary: summary.trim(), ...(kind === 'note' ? {} : { dueDate }) };
      await api(`${LEADS}/${lead.id}/activities`, { method: 'POST', body });
      setSummary('');
    });
  }

  const row = (a: Activity) => {
    const due = !a.doneAt && a.dueDate ? dueText(a.dueDate) : null;
    return (
      <li key={a.id} className="t-list-row">
        <span
          className={`t-ico-tile ${due?.tone ?? ''}`}
          style={a.doneAt ? { opacity: 0.6 } : undefined}
        >
          <Icon name={ACTIVITY[a.kind].icon} size={16} />
        </span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{a.summary}</div>
          <div className="t-muted" style={{ fontSize: 12 }}>
            {tr(ACTIVITY[a.kind].text)}
            {due
              ? tr(' {text}، {dueDate}', { text: due.text, dueDate: formatDate(a.dueDate) })
              : ''}
            {a.doneAt
              ? tr('، {value}{doneAt}', {
                  value: a.kind === 'note' ? '' : tr('تمت '),
                  doneAt: formatDateTime(a.doneAt),
                })
              : ''}
          </div>
        </div>
        {manage ? (
          <div className="t-row">
            {a.kind !== 'note' && (open || a.doneAt === null) ? (
              <button
                type="button"
                className="t-btn t-btn-ghost t-btn-sm"
                disabled={busy}
                aria-label={`${a.doneAt ? tr('لم تتم') : tr('تمت')}: ${a.summary}`}
                onClick={() =>
                  void send(async () => {
                    await api(`${ACTIVITIES}/${a.id}`, {
                      method: 'PATCH',
                      body: { done: !a.doneAt },
                    });
                  })
                }
              >
                {a.doneAt ? tr('لم تتم') : tr('تمت')}
              </button>
            ) : null}
            <button
              type="button"
              className="t-btn t-btn-icon t-btn-ghost t-btn-sm"
              disabled={busy}
              aria-label={tr('حذف: {summary}', { summary: a.summary })}
              onClick={() => void send(() => api(`${ACTIVITIES}/${a.id}`, { method: 'DELETE' }))}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        ) : null}
      </li>
    );
  };

  return (
    <section className="t-panel" aria-labelledby="h-todo">
      <div className="t-panel-h">
        <h2 id="h-todo">{tr('المتابعات والملاحظات')}</h2>
      </div>
      {manage ? (
        <form
          className="t-panel-b"
          onSubmit={add}
          style={{ display: 'grid', gap: 12, borderBottom: '1px solid var(--border)' }}
        >
          <Messages error={error} />
          {open ? (
            <div className="t-seg" role="group" aria-label={tr('نوع المتابعة')}>
              {KINDS.map((k) => (
                <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>
                  {tr(ACTIVITY[k].text)}
                </button>
              ))}
            </div>
          ) : null}
          <div className="t-field">
            <label className="t-label" htmlFor={summaryId}>
              {kind === 'note' ? tr('الملاحظة') : tr('المطلوب', undefined, 'need')}
            </label>
            <textarea
              id={summaryId}
              className="t-textarea"
              rows={2}
              maxLength={2000}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
            />
          </div>
          <div className="t-row" style={{ alignItems: 'flex-end' }}>
            {kind !== 'note' ? (
              <Field
                label={tr('الموعد')}
                type="date"
                required
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
              />
            ) : null}
            <button type="submit" className="t-btn t-btn-secondary" disabled={busy || !valid}>
              {kind === 'note' ? tr('إضافة ملاحظة') : tr('إضافة متابعة')}
            </button>
          </div>
        </form>
      ) : null}
      {lead.activities.length === 0 ? (
        <Empty title={tr('لا توجد متابعات بعد')} icon="info" />
      ) : (
        <ul className="t-list">{[...todo, ...done].map(row)}</ul>
      )}
    </section>
  );
}
