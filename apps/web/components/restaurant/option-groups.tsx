'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { latin } from '../sales/common';
import { Alert, Dialog, Field } from '../ui';
import { CandidateSearch } from './candidate-search';
import { R, useRun, type OptionGroup } from './data';
import { tr } from '../../lib/i18n';

interface Row {
  key: string;
  id?: string;
  name: string;
  itemId: string | null;
  itemName: string | null;
}

export function OptionGroups({
  groups,
  onChanged,
}: {
  groups: OptionGroup[];
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState<OptionGroup | 'new' | null>(null);
  return (
    <section className="t-panel" aria-label={tr('مجموعات الخيارات')}>
      <div className="t-panel-h">
        <h2>{tr('مجموعات الخيارات')}</h2>
        <button
          type="button"
          className="t-btn t-btn-secondary rs-touch t-push"
          onClick={() => setEditing('new')}
        >
          {tr('مجموعة جديدة')}
        </button>
      </div>
      {groups.length ? (
        <ul className="t-list">
          {groups.map((g) => (
            <li key={g.id} className="t-list-row rs-name-row">
              <div className="rs-grow">
                <b>{g.name}</b>
                <div className="t-muted">{g.options.map((o) => o.name).join(tr('، '))}</div>
              </div>
              <button
                type="button"
                className="t-btn t-btn-ghost rs-touch"
                aria-label={tr('تعديل {name}', { name: g.name })}
                onClick={() => setEditing(g)}
              >
                {tr('تعديل')}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="rs-empty">{tr('مثل الحجم أو الإضافات. اختيارية.')}</p>
      )}
      {editing ? (
        <GroupDialog
          group={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            onChanged();
          }}
        />
      ) : null}
    </section>
  );
}

const blank = (): Row => ({ key: crypto.randomUUID(), name: '', itemId: null, itemName: null });

function GroupDialog({
  group,
  onDone,
  onClose,
}: {
  group?: OptionGroup;
  onDone: () => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(group?.name ?? '');
  const [min, setMin] = useState(String(group?.minChoices ?? 0));
  const [max, setMax] = useState(String(group?.maxChoices ?? 1));
  const [rows, setRows] = useState<Row[]>(() =>
    group
      ? group.options.map((o) => ({
          key: o.id,
          id: o.id,
          name: o.name,
          itemId: o.itemId,
          itemName: o.itemName,
        }))
      : [blank()],
  );
  const [linking, setLinking] = useState<string | null>(null);
  const { busy, error, run } = useRun();
  const [low, high] = [latin(min), latin(max)];
  const valid =
    name.trim() !== '' &&
    /^\d{1,2}$/.test(low) &&
    /^[1-9]\d?$/.test(high) &&
    Number(low) <= Number(high) &&
    // More required than there are would make its items impossible to order.
    Number(low) <= rows.length &&
    rows.length > 0 &&
    rows.length <= 50 &&
    rows.every((r) => r.name.trim());
  const patch = (key: string, p: Partial<Row>) =>
    setRows((all) => all.map((r) => (r.key === key ? { ...r, ...p } : r)));

  const save = () =>
    run(async () => {
      await api(group ? `${R}/option-groups/${group.id}` : `${R}/option-groups`, {
        method: group ? 'PUT' : 'POST',
        body: {
          name: name.trim(),
          minChoices: Number(low),
          maxChoices: Number(high),
          options: rows.map((r) => ({
            ...(r.id ? { id: r.id } : {}),
            name: r.name.trim(),
            ...(r.itemId ? { itemId: r.itemId } : {}),
          })),
        },
      });
      onDone();
    });
  const remove = () =>
    run(async () => {
      await api(`${R}/option-groups/${group!.id}`, { method: 'DELETE' });
      onDone();
    });

  return (
    <Dialog
      wide
      title={group ? group.name : tr('مجموعة خيارات جديدة')}
      onClose={onClose}
      footer={
        <>
          {group ? (
            <button
              type="button"
              className="t-btn t-btn-danger-quiet"
              disabled={busy}
              onClick={() => void remove()}
            >
              {tr('حذف')}
            </button>
          ) : null}
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('تراجع')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={!valid || busy}
            onClick={() => void save()}
          >
            {tr('حفظ')}
          </button>
        </>
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('اسم المجموعة')}
        maxLength={60}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <div className="rs-pair">
        <Field
          label={tr('أقل عدد اختيارات')}
          inputMode="numeric"
          value={min}
          onChange={(e) => setMin(e.target.value)}
        />
        <Field
          label={tr('أكثر عدد اختيارات')}
          inputMode="numeric"
          value={max}
          onChange={(e) => setMax(e.target.value)}
        />
      </div>
      {rows.map((r, i) => (
        <div key={r.key} className="rs-option">
          <Field
            label={tr('الخيار {n}', { n: i + 1 })}
            maxLength={60}
            value={r.name}
            onChange={(e) => patch(r.key, { name: e.target.value })}
          />
          <div className="t-row">
            <span className="t-muted">
              {r.itemId
                ? tr('يُحاسب كصنف: {name}', { name: r.itemName ?? '' })
                : tr('بدون سعر إضافي')}
            </span>
            <button
              type="button"
              className="t-btn t-btn-ghost rs-touch"
              aria-label={tr('ربط الخيار {n} بصنف', { n: i + 1 })}
              onClick={() => setLinking(linking === r.key ? null : r.key)}
            >
              {tr('ربط بصنف')}
            </button>
            {r.itemId ? (
              <button
                type="button"
                className="t-btn t-btn-ghost rs-touch"
                onClick={() => patch(r.key, { itemId: null, itemName: null })}
              >
                {tr('بدون سعر')}
              </button>
            ) : null}
            <button
              type="button"
              className="t-btn t-btn-danger-quiet rs-touch"
              aria-label={tr('حذف الخيار {n}', { n: i + 1 })}
              onClick={() => setRows((all) => all.filter((x) => x.key !== r.key))}
            >
              {tr('حذف')}
            </button>
          </div>
          {linking === r.key ? (
            <CandidateSearch
              forOption
              onPick={(c) => {
                patch(r.key, { itemId: c.id, itemName: c.name, name: r.name || c.name });
                setLinking(null);
              }}
            />
          ) : null}
        </div>
      ))}
      <button
        type="button"
        className="t-btn t-btn-secondary rs-touch"
        onClick={() => setRows((all) => [...all, blank()])}
      >
        {tr('خيار جديد')}
      </button>
    </Dialog>
  );
}
