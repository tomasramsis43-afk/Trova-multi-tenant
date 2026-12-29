'use client';

import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { DISTRIBUTION_ERRORS } from '../../lib/messages/distribution';
import { DialogButtons, errorText, grid, Pending, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { DIST, WEEKDAYS, type Rep, type RouteDetail, type Shop } from './data';

/** A route's name, rep and days, and the customers on it in the order they are visited. */
export function RouteDialog({
  id,
  onClose,
  onSaved,
}: {
  id?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const reps = useLoad(() => api<Rep[]>(`${DIST}/reps`), '', DISTRIBUTION_ERRORS);
  const found = useLoad(
    async () => (id ? await api<RouteDetail>(`${DIST}/routes/${id}`) : null),
    id ?? '',
    DISTRIBUTION_ERRORS,
  );
  const [form, setForm] = useState<{
    name: string;
    repId: string;
    weekdays: number[];
    isActive: boolean;
    stops: Shop[];
  } | null>(id ? null : { name: '', repId: '', weekdays: [], isActive: true, stops: [] });
  const [q, setQ] = useState('');
  const matches = useLoad(
    () => api<Shop[]>(`${DIST}/customers${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`),
    q.trim(),
    DISTRIBUTION_ERRORS,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A new route is saved once; if its stops then fail, saving again does not make it twice.
  const [savedId, setSavedId] = useState(id);

  useEffect(() => {
    const r = found.data;
    if (r) {
      setForm({
        name: r.name,
        repId: r.repId,
        weekdays: r.weekdays,
        isActive: r.isActive,
        stops: r.stops,
      });
    }
  }, [found.data]);

  const set = (patch: Partial<NonNullable<typeof form>>) =>
    setForm((f) => (f ? { ...f, ...patch } : f));
  const active = reps.data?.filter((r) => r.isActive || r.id === form?.repId) ?? [];
  const valid = Boolean(form?.name.trim() && form.repId && form.weekdays.length);

  function move(index: number, by: -1 | 1) {
    if (!form) return;
    const stops = [...form.stops];
    const [shop] = stops.splice(index, 1);
    stops.splice(index + by, 0, shop!);
    set({ stops });
  }

  async function submit() {
    if (!form) return;
    setBusy(true);
    setError(null);
    try {
      let routeId = savedId;
      const body = { name: form.name.trim(), repId: form.repId, weekdays: form.weekdays };
      if (routeId) {
        await api(`${DIST}/routes/${routeId}`, {
          method: 'PATCH',
          body: { ...body, isActive: form.isActive },
        });
      } else {
        routeId = (await api<{ id: string }>(`${DIST}/routes`, { method: 'POST', body })).id;
        setSavedId(routeId);
      }
      await api(`${DIST}/routes/${routeId}/stops`, {
        method: 'PUT',
        body: { customerIds: form.stops.map((s) => s.id) },
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, DISTRIBUTION_ERRORS));
      setBusy(false);
    }
  }

  const added = new Set(form?.stops.map((s) => s.id));
  return (
    <Dialog
      wide
      title={id ? tr('تعديل خط السير') : tr('خط سير جديد')}
      onClose={onClose}
      footer={
        <DialogButtons onClose={onClose} disabled={busy || !valid} onSave={() => void submit()} />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {!form || !reps.data ? (
        <Pending
          error={found.error ?? reps.error}
          retry={() => {
            found.reload();
            reps.reload();
          }}
        />
      ) : (
        <>
          <div style={grid}>
            <Field
              label={tr('اسم الخط')}
              placeholder={tr('مثل: شمال الرياض')}
              maxLength={120}
              value={form.name}
              onChange={(e) => set({ name: e.target.value })}
            />
            <SelectField
              label={tr('المندوب')}
              value={form.repId}
              onChange={(e) => set({ repId: e.target.value })}
            >
              <option value="">{tr('اختر المندوب')}</option>
              {active.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </SelectField>
          </div>
          <div className="t-row" role="group" aria-label={tr('أيام الزيارة')}>
            {WEEKDAYS.map((day, n) => (
              <label key={day} className="t-check">
                <input
                  type="checkbox"
                  checked={form.weekdays.includes(n)}
                  onChange={(e) =>
                    set({
                      weekdays: e.target.checked
                        ? [...form.weekdays, n].sort()
                        : form.weekdays.filter((d) => d !== n),
                    })
                  }
                />
                {tr(day)}
              </label>
            ))}
          </div>
          {id ? (
            <label className="t-check">
              <input
                type="checkbox"
                checked={form.isActive}
                onChange={(e) => set({ isActive: e.target.checked })}
              />
              {tr('خط السير مفعّل')}
            </label>
          ) : null}
          <h3>{tr('العملاء بالترتيب')}</h3>
          {form.stops.length ? (
            <ol className="t-list">
              {form.stops.map((s, i) => (
                <li key={s.id} className="t-list-row t-row">
                  <span>
                    {i + 1}. {s.nameAr}
                    <span className="t-muted"> {s.district ?? s.city ?? ''}</span>
                  </span>
                  <span className="t-row t-push">
                    <button
                      type="button"
                      className="t-btn t-btn-ghost"
                      disabled={i === 0}
                      aria-label={tr('لأعلى')}
                      onClick={() => move(i, -1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="t-btn t-btn-ghost"
                      disabled={i === form.stops.length - 1}
                      aria-label={tr('لأسفل')}
                      onClick={() => move(i, 1)}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className="t-btn t-btn-ghost"
                      onClick={() => set({ stops: form.stops.filter((x) => x.id !== s.id) })}
                    >
                      {tr('إزالة')}
                    </button>
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="t-muted">{tr('لم تُضِف عملاء بعد.')}</p>
          )}
          <Field
            label={tr('ابحث عن عميل لإضافته')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <div className="t-row">
            {matches.data
              ?.filter((s) => !added.has(s.id))
              .slice(0, 12)
              .map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className="t-btn"
                  onClick={() => set({ stops: [...form.stops, s] })}
                >
                  + {s.nameAr}
                </button>
              ))}
          </div>
        </>
      )}
    </Dialog>
  );
}
