'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { latin } from '../sales/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { R, useRun, type Area, type FloorTable } from './data';

type Editing = { table: FloorTable | null; areaId: string };

/** The tables of each area, added and edited in one dialog. */
export function TablesPanel({ areas, onChanged }: { areas: Area[]; onChanged: () => void }) {
  const [editing, setEditing] = useState<Editing | null>(null);
  return (
    <section className="t-panel" aria-label="الطاولات">
      <div className="t-panel-h">
        <h2>الطاولات</h2>
      </div>
      {areas.length ? (
        areas.map((area) => (
          <div key={area.id} className="rs-block">
            <div className="t-row">
              <h3>{area.name}</h3>
              <button
                type="button"
                className="t-btn t-btn-secondary rs-touch t-push"
                aria-label={`طاولة جديدة في ${area.name}`}
                onClick={() => setEditing({ table: null, areaId: area.id })}
              >
                طاولة جديدة
              </button>
            </div>
            <div className="rs-tables">
              {area.tables.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className="rs-table"
                  data-state={t.isActive ? undefined : 'off'}
                  aria-label={`تعديل طاولة ${t.name}`}
                  onClick={() => setEditing({ table: t, areaId: area.id })}
                >
                  <b>{t.name}</b>
                  <span className="t-muted">
                    <span className="t-num">{t.seats}</span> مقاعد
                  </span>
                  {t.isActive ? null : <span className="t-badge">موقوفة</span>}
                </button>
              ))}
            </div>
          </div>
        ))
      ) : (
        <p className="rs-empty">أضف منطقة أولًا، مثل الصالة أو الحديقة.</p>
      )}
      {editing ? (
        <TableDialog
          areas={areas}
          editing={editing}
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

function TableDialog({
  areas,
  editing,
  onClose,
  onDone,
}: {
  areas: Area[];
  editing: Editing;
  onClose: () => void;
  onDone: () => void;
}) {
  const { table } = editing;
  const [name, setName] = useState(table?.name ?? '');
  const [seats, setSeats] = useState(String(table?.seats ?? 4));
  const [areaId, setAreaId] = useState(editing.areaId);
  const [isActive, setActive] = useState(table?.isActive ?? true);
  const { busy, error, run } = useRun();
  const count = latin(seats);
  const valid = name.trim() !== '' && /^[1-9]\d?$/.test(count);

  const save = () =>
    run(async () => {
      const body = { name: name.trim(), seats: Number(count), areaId };
      if (table) {
        await api(`${R}/tables/${table.id}`, { method: 'PATCH', body: { ...body, isActive } });
      } else await api(`${R}/tables`, { method: 'POST', body });
      onDone();
    });
  const remove = () =>
    run(async () => {
      await api(`${R}/tables/${table!.id}`, { method: 'DELETE' });
      onDone();
    });

  return (
    <Dialog
      title={table ? `طاولة ${table.name}` : 'طاولة جديدة'}
      onClose={onClose}
      footer={
        <>
          {table ? (
            <button
              type="button"
              className="t-btn t-btn-danger-quiet"
              disabled={busy}
              onClick={() => void remove()}
            >
              حذف
            </button>
          ) : null}
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            تراجع
          </button>
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={!valid || busy}
            onClick={() => void save()}
          >
            حفظ
          </button>
        </>
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label="اسم أو رقم الطاولة"
        maxLength={30}
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Field
        label="عدد المقاعد"
        inputMode="numeric"
        value={seats}
        onChange={(e) => setSeats(e.target.value)}
      />
      <SelectField label="المنطقة" value={areaId} onChange={(e) => setAreaId(e.target.value)}>
        {areas.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
      </SelectField>
      {table ? (
        <label className="t-check">
          <input type="checkbox" checked={isActive} onChange={(e) => setActive(e.target.checked)} />
          الطاولة تستقبل طلبات
        </label>
      ) : null}
    </Dialog>
  );
}
