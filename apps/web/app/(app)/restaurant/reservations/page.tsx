'use client';

import { useState, type FormEvent } from 'react';
import { BranchPicker } from '../../../../components/restaurant/branch-picker';
import { R, useBranch, useLive, useRun, type Area } from '../../../../components/restaurant/data';
import { Alert, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { tr } from '../../../../lib/i18n';
import { today } from '../../../../lib/ledger';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

interface Reservation {
  id: string;
  tableId: string | null;
  at: string;
  guests: number;
  name: string;
  phone: string | null;
  status: 'booked' | 'seated' | 'cancelled' | 'no_show';
}

const STATUS = {
  booked: 'محجوز',
  seated: 'حضر',
  cancelled: 'ملغى',
  no_show: 'لم يحضر',
} as const;

export default function ReservationsPage() {
  const { access } = useSession();
  const { branches, branchId, choose, error: branchError } = useBranch();
  const [day, setDay] = useState(today());
  const list = useLive(
    () => api<Reservation[]>(`${R}/reservations?branchId=${branchId}&day=${day}`),
    branchId && `${branchId} ${day}`,
  );
  const floor = useLive(() => api<{ areas: Area[] }>(`${R}/floor?branchId=${branchId}`), branchId);
  const { busy, error, run } = useRun();
  const [form, setForm] = useState({
    time: '19:00',
    guests: '2',
    name: '',
    phone: '',
    tableId: '',
  });
  const manage = can(access, 'restaurant.orders.manage');
  const tables = (floor.data?.areas ?? []).flatMap((a) => a.tables.filter((t) => t.isActive));

  async function add(e: FormEvent) {
    e.preventDefault();
    const ok = await run(async () => {
      await api(`${R}/reservations`, {
        method: 'POST',
        body: {
          branchId,
          // The time as the person at this screen means it.
          at: new Date(`${day}T${form.time}`).toISOString(),
          guests: Number(form.guests),
          name: form.name,
          phone: form.phone || null,
          tableId: form.tableId || null,
        },
      });
      await list.reload();
    });
    if (ok) setForm({ ...form, name: '', phone: '' });
  }

  const set = (id: string, status: Reservation['status']) =>
    void run(async () => {
      await api(`${R}/reservations/${id}`, { method: 'PATCH', body: { status } });
      await list.reload();
    });

  const failed = branchError ?? error ?? list.error;
  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('الحجوزات')}</h1>
          <p>{tr('حجز الطاولات بدون دفعة مقدمة.')}</p>
        </div>
        <div className="t-row t-push">
          <BranchPicker branches={branches} value={branchId} onChange={choose} />
          <Field
            label={tr('اليوم')}
            type="date"
            value={day}
            onChange={(e) => setDay(e.target.value)}
          />
        </div>
      </div>
      {failed ? <Alert tone="bad" title={failed} /> : null}
      {manage ? (
        <form className="t-panel t-row" onSubmit={(e) => void add(e)}>
          <Field
            label={tr('الوقت')}
            type="time"
            required
            value={form.time}
            onChange={(e) => setForm({ ...form, time: e.target.value })}
          />
          <Field
            label={tr('عدد الضيوف')}
            type="number"
            min={1}
            required
            value={form.guests}
            onChange={(e) => setForm({ ...form, guests: e.target.value })}
          />
          <Field
            label={tr('الاسم')}
            required
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
          <Field
            label={tr('الهاتف')}
            value={form.phone}
            onChange={(e) => setForm({ ...form, phone: e.target.value })}
          />
          <SelectField
            label={tr('الطاولة')}
            value={form.tableId}
            onChange={(e) => setForm({ ...form, tableId: e.target.value })}
          >
            <option value="">{tr('بدون تحديد')}</option>
            {tables.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </SelectField>
          <button type="submit" className="t-btn t-btn-primary" disabled={busy || !branchId}>
            {tr('حجز')}
          </button>
        </form>
      ) : null}
      {!list.data ? (
        list.error ? null : (
          <Loading />
        )
      ) : list.data.length ? (
        <table className="t-table">
          <tbody>
            {list.data.map((r) => (
              <tr key={r.id}>
                <td className="t-num">
                  {new Date(r.at).toLocaleTimeString('en-GB', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </td>
                <td>{r.name}</td>
                <td className="t-num">{r.guests}</td>
                <td className="t-num">{r.phone}</td>
                <td>{tables.find((t) => t.id === r.tableId)?.name}</td>
                <td>{tr(STATUS[r.status])}</td>
                <td>
                  {manage && r.status === 'booked'
                    ? (['seated', 'no_show', 'cancelled'] as const).map((s) => (
                        <button
                          key={s}
                          type="button"
                          className="t-btn t-btn-secondary"
                          disabled={busy}
                          onClick={() => set(r.id, s)}
                        >
                          {tr(STATUS[s])}
                        </button>
                      ))
                    : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <Empty title={tr('لا توجد حجوزات في هذا اليوم')} />
      )}
    </>
  );
}
