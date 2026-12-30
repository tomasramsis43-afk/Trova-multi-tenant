'use client';

import { useId, useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { today } from '../../lib/ledger';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { Attachments } from '../attachments/attachments';
import { ConfirmDialog, latin, Messages, useAction, useLoad } from '../sales/common';
import { Dialog, Empty, Field, Loading } from '../ui';
import { PROJECTS, type ProjectDetail } from './data';

type Kind = 'labour' | 'equipment';

interface Line {
  kind: Kind;
  name: string;
  count: number;
  hours: string | null;
}

interface Entry {
  id: string;
  date: string;
  weather: string | null;
  work: string | null;
  issues: string | null;
  author: string | null;
  lines: Line[];
}

interface Row {
  kind: Kind;
  name: string;
  count: string;
  hours: string;
}

const HOURS = /^\d{1,2}(\.\d{1,2})?$/;
const valid = (r: Row) =>
  Boolean(r.name.trim()) &&
  /^[1-9]\d{0,4}$/.test(r.count) &&
  (!r.hours || (HOURS.test(r.hours) && Number(r.hours) > 0 && Number(r.hours) <= 24));
const touched = (r: Row) => Boolean(r.name || r.count || r.hours);

const title = (kind: Kind) => (kind === 'labour' ? tr('العمالة') : tr('المعدات'));

/** The daily record of a site: the work done, the labour and equipment there, and photos. */
export function SiteDiary({ project }: { project: ProjectDetail }) {
  const { access } = useSession();
  const closed = project.status === 'done' || project.status === 'cancelled';
  const write =
    !closed && (can(access, 'projects.projects.manage') || can(access, 'projects.tasks.manage'));
  // Empty: the latest entries whatever their month.
  const [month, setMonth] = useState('');
  const base = `${PROJECTS}/${project.id}/diary`;
  // A browser without a month picker types into a text box: only a whole month is asked for.
  const asked = /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : '';
  const list = useLoad(
    () => api<Entry[]>(asked ? `${base}?month=${asked}` : base),
    `${project.id}:${asked}`,
  );
  const [editing, setEditing] = useState<Entry | 'new' | null>(null);
  const [removing, setRemoving] = useState<Entry | null>(null);
  const [photos, setPhotos] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  return (
    <section style={{ display: 'grid', gap: 12 }} aria-label={tr('يومية الموقع')}>
      <div className="t-row">
        <Field
          label={tr('الشهر')}
          type="month"
          value={month}
          onChange={(e) => setMonth(e.target.value)}
        />
        {write ? (
          <button
            type="button"
            className="t-btn t-btn-primary t-push"
            onClick={() => setEditing('new')}
          >
            {tr('يومية جديدة')}
          </button>
        ) : null}
      </div>
      <Messages error={error ?? list.error} />
      {!list.data ? (
        list.error ? null : (
          <Loading />
        )
      ) : list.data.length === 0 ? (
        <Empty title={tr('لا توجد يوميات بعد')} icon="info">
          {tr('سجّل كل يوم ما تم في الموقع، والعمالة والمعدات، وصور العمل.')}
        </Empty>
      ) : (
        list.data.map((e) => (
          <article className="t-panel" key={e.id}>
            <div className="t-panel-h">
              <h2 className="t-num">{formatDate(e.date)}</h2>
              <span className="t-row t-push">
                <button
                  type="button"
                  className="t-btn t-btn-ghost t-btn-sm"
                  aria-expanded={photos === e.id}
                  onClick={() => setPhotos(photos === e.id ? null : e.id)}
                >
                  {tr('الصور')}
                </button>
                {write ? (
                  <>
                    <button
                      type="button"
                      className="t-btn t-btn-ghost t-btn-sm"
                      onClick={() => setEditing(e)}
                    >
                      {tr('تعديل')}
                    </button>
                    <button
                      type="button"
                      className="t-btn t-btn-danger-quiet t-btn-sm"
                      onClick={() => setRemoving(e)}
                    >
                      {tr('حذف')}
                    </button>
                  </>
                ) : null}
              </span>
            </div>
            <div className="t-panel-b" style={{ display: 'grid', gap: 8 }}>
              {e.work ? <p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{e.work}</p> : null}
              {e.issues ? (
                <p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>
                  <b>{tr('معوقات وملاحظات:')}</b> {e.issues}
                </p>
              ) : null}
              {(['labour', 'equipment'] as Kind[]).map((kind) => {
                const lines = e.lines.filter((l) => l.kind === kind);
                return lines.length ? (
                  <p key={kind} style={{ margin: 0 }}>
                    <b>{title(kind)}:</b>{' '}
                    {lines
                      .map((l) =>
                        l.hours
                          ? tr('{name} × {count} ({hours} ساعة)', {
                              name: l.name,
                              count: l.count,
                              hours: l.hours,
                            })
                          : tr('{name} × {count}', { name: l.name, count: l.count }),
                      )
                      .join(tr('، '))}
                  </p>
                ) : null;
              })}
              <span className="t-faint">{[e.weather, e.author].filter(Boolean).join(' · ')}</span>
              {photos === e.id ? <Attachments kind="site-logs" id={e.id} canWrite={write} /> : null}
            </div>
          </article>
        ))
      )}
      {editing ? (
        <EntryDialog
          base={base}
          entry={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={(id, isNew) => {
            setEditing(null);
            // A new entry opens on its photos, which are added after it is saved.
            if (isNew) setPhotos(id);
            list.reload();
          }}
        />
      ) : null}
      {removing ? (
        <ConfirmDialog
          title={tr('حذف يومية')}
          confirm={tr('حذف')}
          danger
          busy={busy}
          onClose={() => setRemoving(null)}
          onConfirm={() =>
            void run(async () => {
              await api(`${base}/${removing.id}`, { method: 'DELETE' });
              list.reload();
            }).then(() => setRemoving(null))
          }
        >
          {tr('تُحذف يومية {date} وصورها نهائيًا.', { date: formatDate(removing.date) })}
        </ConfirmDialog>
      ) : null}
    </section>
  );
}

function EntryDialog({
  base,
  entry,
  onClose,
  onSaved,
}: {
  base: string;
  entry?: Entry;
  onClose: () => void;
  onSaved: (id: string, isNew: boolean) => void;
}) {
  const workId = useId();
  const issuesId = useId();
  const [head, setHead] = useState({
    date: entry?.date ?? today(),
    weather: entry?.weather ?? '',
    work: entry?.work ?? '',
    issues: entry?.issues ?? '',
  });
  const [rows, setRows] = useState<Row[]>(
    entry?.lines.map((l) => ({
      kind: l.kind,
      name: l.name,
      count: String(l.count),
      hours: l.hours ?? '',
    })) ?? [],
  );
  const { busy, error, run } = useAction();
  const set = (i: number, patch: Partial<Row>) =>
    setRows((all) => all.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  const filled = rows.filter(touched);
  const ok =
    Boolean(head.date) &&
    filled.every(valid) &&
    Boolean(head.work.trim() || head.issues.trim() || filled.length);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!ok) return;
    const body = {
      date: head.date,
      weather: head.weather.trim() || null,
      work: head.work.trim() || null,
      issues: head.issues.trim() || null,
      lines: filled.map((r) => ({
        kind: r.kind,
        name: r.name.trim(),
        count: Number(r.count),
        hours: r.hours || null,
      })),
    };
    await run(async () => {
      const r = await api<{ id: string }>(entry ? `${base}/${entry.id}` : base, {
        method: entry ? 'PUT' : 'POST',
        body,
      });
      onSaved(r.id, !entry);
    });
  }

  return (
    <Dialog
      wide
      title={entry ? tr('تعديل اليومية') : tr('يومية جديدة')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إلغاء')}
          </button>
          <button
            type="submit"
            form="diary-form"
            className="t-btn t-btn-primary"
            disabled={busy || !ok}
          >
            {tr('حفظ')}
          </button>
        </>
      }
    >
      <Messages error={error} />
      <form id="diary-form" onSubmit={save} style={{ display: 'grid', gap: 12 }}>
        <Field
          label={tr('التاريخ')}
          type="date"
          max={today()}
          value={head.date}
          onChange={(e) => setHead((h) => ({ ...h, date: e.target.value }))}
        />
        <Field
          label={tr('حالة الطقس')}
          maxLength={100}
          value={head.weather}
          onChange={(e) => setHead((h) => ({ ...h, weather: e.target.value }))}
        />
        <div className="t-field">
          <label className="t-label" htmlFor={workId}>
            {tr('الأعمال المنفذة')}
          </label>
          <textarea
            id={workId}
            className="t-input"
            rows={4}
            maxLength={4000}
            value={head.work}
            onChange={(e) => setHead((h) => ({ ...h, work: e.target.value }))}
          />
        </div>
        <div className="t-field">
          <label className="t-label" htmlFor={issuesId}>
            {tr('معوقات وملاحظات')}
          </label>
          <textarea
            id={issuesId}
            className="t-input"
            rows={2}
            maxLength={2000}
            value={head.issues}
            onChange={(e) => setHead((h) => ({ ...h, issues: e.target.value }))}
          />
        </div>
        {rows.map((r, i) => (
          <div className="t-line" key={i}>
            <div className="t-line-fields">
              <Field
                label={r.kind === 'labour' ? tr('المهنة أو الطاقم') : tr('المعدة')}
                maxLength={100}
                value={r.name}
                onChange={(e) => set(i, { name: e.target.value })}
              />
              <Field
                label={tr('العدد')}
                inputMode="numeric"
                dir="ltr"
                value={r.count}
                onChange={(e) => set(i, { count: latin(e.target.value) })}
              />
              <Field
                label={tr('ساعات العمل')}
                inputMode="decimal"
                dir="ltr"
                value={r.hours}
                onChange={(e) => set(i, { hours: latin(e.target.value) })}
              />
            </div>
            <button
              type="button"
              className="t-btn t-btn-ghost t-btn-sm"
              onClick={() => setRows((all) => all.filter((_, n) => n !== i))}
            >
              {tr('حذف السطر')}
            </button>
          </div>
        ))}
        <div className="t-row">
          {(['labour', 'equipment'] as Kind[]).map((kind) => (
            <button
              key={kind}
              type="button"
              className="t-btn t-btn-secondary t-btn-sm"
              disabled={rows.length >= 100}
              onClick={() => setRows((all) => [...all, { kind, name: '', count: '', hours: '' }])}
            >
              {kind === 'labour' ? tr('إضافة عمالة') : tr('إضافة معدة')}
            </button>
          ))}
        </div>
      </form>
    </Dialog>
  );
}
