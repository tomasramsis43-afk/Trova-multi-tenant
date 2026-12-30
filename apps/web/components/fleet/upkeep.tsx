'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { today } from '../../lib/ledger';
import { FLEET_ERRORS } from '../../lib/messages/fleet';
import { latin } from '../inventory/common';
import { ConfirmDialog, DialogButtons, grid, Pending, useLoad } from '../purchases/common';
import { Alert, Dialog, Field } from '../ui';
import { FLEET, type Upkeep, type Vehicle } from './data';
import { useSave } from './dialogs';

const isCount = (v: string) => v === '' || /^\d{1,8}$/.test(v);
const DUE = {
  due: { text: 'مستحقة', tone: 'is-bad' },
  soon: { text: 'اقتربت', tone: 'is-warn' },
  ok: { text: 'سارية', tone: 'is-ok' },
} as const;

type Open =
  | { kind: 'plan' | 'block' }
  | { kind: 'done'; id: string; name: string }
  | { kind: 'remove'; path: string; title: string };

/** Service due by kilometres or months, and the days the car is in the workshop. */
export function UpkeepPanel({
  vehicle,
  manage,
  onChange,
}: {
  vehicle: Vehicle;
  manage: boolean;
  onChange: () => void;
}) {
  const data = useLoad(
    () => api<Upkeep>(`${FLEET}/vehicles/${vehicle.id}/upkeep`),
    `${vehicle.id}:${vehicle.odometer}`,
    FLEET_ERRORS,
  );
  const [open, setOpen] = useState<Open | null>(null);
  const saved = () => {
    setOpen(null);
    data.reload();
    onChange();
  };
  const action = useSave(saved);
  return (
    <section className="t-panel t-panel-b">
      <h2>{tr('الصيانة الدورية')}</h2>
      {action.error ? <Alert tone="bad" title={action.error} /> : null}
      {!data.data ? (
        <Pending error={data.error} retry={data.reload} />
      ) : (
        <>
          {data.data.plans.length === 0 ? (
            <p className="t-muted">{tr('لا توجد صيانة دورية مسجلة')}</p>
          ) : (
            <ul>
              {data.data.plans.map((p) => (
                <li key={p.id} className="t-row">
                  <span>{p.name}</span>
                  <span className={`t-badge ${DUE[p.due].tone}`}>{tr(DUE[p.due].text)}</span>
                  <span className="t-muted">
                    {p.nextKm !== null ? tr('عند {km} كم', { km: p.nextKm }) : ''}{' '}
                    {p.nextDate ? tr('بتاريخ {date}', { date: formatDate(p.nextDate) }) : ''}
                  </span>
                  {manage ? (
                    <>
                      <button
                        type="button"
                        className="t-btn t-btn-secondary t-btn-sm t-push"
                        onClick={() => setOpen({ kind: 'done', id: p.id, name: p.name })}
                      >
                        {tr('تمت الصيانة')}
                      </button>
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm"
                        onClick={() =>
                          setOpen({
                            kind: 'remove',
                            path: `service-plans/${p.id}/stop`,
                            title: `${tr('إيقاف')}: ${p.name}`,
                          })
                        }
                      >
                        {tr('إيقاف')}
                      </button>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {data.data.blocks.length ? (
            <ul>
              {data.data.blocks.map((b) => (
                <li key={b.id} className="t-row">
                  <span className="t-badge is-warn">{tr('في الصيانة')}</span>
                  <span>
                    {formatDate(b.fromDate)} ← {formatDate(b.untilDate)}
                  </span>
                  <span>{b.reason}</span>
                  {manage ? (
                    <button
                      type="button"
                      className="t-btn t-btn-ghost t-btn-sm t-push"
                      onClick={() =>
                        setOpen({
                          kind: 'remove',
                          path: `blocks/${b.id}/cancel`,
                          title: `${tr('إلغاء')}: ${b.reason}`,
                        })
                      }
                    >
                      {tr('إلغاء')}
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
          {manage ? (
            <div className="t-row">
              <button
                type="button"
                className="t-btn t-btn-secondary t-btn-sm"
                onClick={() => setOpen({ kind: 'plan' })}
              >
                {tr('صيانة دورية جديدة')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-ghost t-btn-sm"
                onClick={() => setOpen({ kind: 'block' })}
              >
                {tr('أيام في الصيانة')}
              </button>
            </div>
          ) : null}
        </>
      )}
      {open?.kind === 'plan' ? (
        <PlanDialog vehicle={vehicle} onClose={() => setOpen(null)} onSaved={saved} />
      ) : null}
      {open?.kind === 'block' ? (
        <BlockDialog vehicle={vehicle} onClose={() => setOpen(null)} onSaved={saved} />
      ) : null}
      {open?.kind === 'remove' ? (
        <ConfirmDialog
          title={open.title}
          confirm={tr('تأكيد')}
          danger
          busy={action.busy}
          onClose={() => setOpen(null)}
          onConfirm={() => void action.save(() => api(`${FLEET}/${open.path}`, { method: 'POST' }))}
        >
          <p>{tr('يبقى السجل محفوظًا، ويتوقف أثره من الآن.')}</p>
          <Alert tone="bad">{action.error}</Alert>
        </ConfirmDialog>
      ) : null}
      {open?.kind === 'done' ? (
        <DoneDialog
          vehicle={vehicle}
          id={open.id}
          name={open.name}
          onClose={() => setOpen(null)}
          onSaved={saved}
        />
      ) : null}
    </section>
  );
}

function PlanDialog({
  vehicle,
  onClose,
  onSaved,
}: {
  vehicle: Vehicle;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState('');
  const [km, setKm] = useState('');
  const [months, setMonths] = useState('');
  const [lastKm, setLastKm] = useState(String(vehicle.odometer));
  const [lastDate, setLastDate] = useState(today());
  const { busy, error, save } = useSave(onSaved);
  const [k, m, l] = [latin(km), latin(months), latin(lastKm)];
  const valid = name.trim() && (k || m) && isCount(k) && isCount(m) && l !== '' && isCount(l);
  return (
    <Dialog
      title={tr('صيانة دورية جديدة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={() =>
            void save(() =>
              api(`${FLEET}/vehicles/${vehicle.id}/service-plans`, {
                method: 'POST',
                body: {
                  name: name.trim(),
                  everyKm: k ? Number(k) : null,
                  everyMonths: m ? Number(m) : null,
                  lastKm: Number(l),
                  lastDate,
                },
              }),
            )
          }
          disabled={busy || !valid}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('اسم الصيانة (مثل تغيير الزيت)')}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <div style={grid}>
        <Field
          label={tr('كل كم كيلومتر')}
          inputMode="numeric"
          value={km}
          onChange={(e) => setKm(e.target.value)}
        />
        <Field
          label={tr('أو كل كم شهر')}
          inputMode="numeric"
          value={months}
          onChange={(e) => setMonths(e.target.value)}
        />
        <Field
          label={tr('العداد عند آخر صيانة')}
          inputMode="numeric"
          value={lastKm}
          onChange={(e) => setLastKm(e.target.value)}
        />
        <Field
          label={tr('تاريخ آخر صيانة')}
          type="date"
          value={lastDate}
          max={today()}
          onChange={(e) => setLastDate(e.target.value)}
        />
      </div>
    </Dialog>
  );
}

function DoneDialog({
  vehicle,
  id,
  name,
  onClose,
  onSaved,
}: {
  vehicle: Vehicle;
  id: string;
  name: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [date, setDate] = useState(today());
  const [km, setKm] = useState(String(vehicle.odometer));
  const { busy, error, save } = useSave(onSaved);
  const reading = latin(km);
  return (
    <Dialog
      title={`${tr('تمت الصيانة')}: ${name}`}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={() =>
            void save(() =>
              api(`${FLEET}/service-plans/${id}/done`, {
                method: 'POST',
                body: { date, odometer: Number(reading) },
              }),
            )
          }
          disabled={busy || reading === '' || !isCount(reading)}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <div style={grid}>
        <Field
          label={tr('التاريخ')}
          type="date"
          value={date}
          max={today()}
          onChange={(e) => setDate(e.target.value)}
        />
        <Field
          label={tr('قراءة العداد')}
          inputMode="numeric"
          value={km}
          onChange={(e) => setKm(e.target.value)}
        />
      </div>
      <p className="t-muted">{tr('تُسجَّل تكلفة الصيانة من «تسجيل مصروف».')}</p>
    </Dialog>
  );
}

function BlockDialog({
  vehicle,
  onClose,
  onSaved,
}: {
  vehicle: Vehicle;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [from, setFrom] = useState(today());
  const [until, setUntil] = useState(today());
  const [reason, setReason] = useState('');
  const { busy, error, save } = useSave(onSaved);
  return (
    <Dialog
      title={tr('أيام في الصيانة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={() =>
            void save(() =>
              api(`${FLEET}/vehicles/${vehicle.id}/blocks`, {
                method: 'POST',
                body: { fromDate: from, untilDate: until, reason: reason.trim() },
              }),
            )
          }
          disabled={busy || !reason.trim() || until < from}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <div style={grid}>
        <Field
          label={tr('من تاريخ')}
          type="date"
          value={from}
          onChange={(e) => setFrom(e.target.value)}
        />
        <Field
          label={tr('إلى تاريخ')}
          type="date"
          value={until}
          onChange={(e) => setUntil(e.target.value)}
        />
      </div>
      <Field label={tr('السبب')} value={reason} onChange={(e) => setReason(e.target.value)} />
      <p className="t-muted">{tr('لا تُحجز السيارة ولا تخرج في رحلة خلال هذه الأيام.')}</p>
    </Dialog>
  );
}
