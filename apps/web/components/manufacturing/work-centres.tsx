'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { MANUFACTURING_ERRORS } from '../../lib/messages/manufacturing';
import { tr } from '../../lib/i18n';
import { latin, PRICE_RE } from '../inventory/common';
import { useLoad } from '../purchases/common';
import { FailureAlert, MFG, useMfgAccess, useMfgSave, type WorkCentre } from './data';

const PATH = `${MFG}/settings/work-centres`;
const DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

export function WorkCentres() {
  const { may } = useMfgAccess();
  const manage = may('settings.manage') && may('costs.view');
  const list = useLoad(() => api<WorkCentre[]>(PATH), 'work-centres', MANUFACTURING_ERRORS);
  const [name, setName] = useState('');
  const [rate, setRate] = useState('');
  const { busy, failure, save } = useMfgSave();
  const machines = useLoad(
    () =>
      manage
        ? api<{ id: string; name: string }[]>(`${MFG}/settings/machines`)
        : Promise.resolve([]),
    String(manage),
    MANUFACTURING_ERRORS,
  );
  const change = (c: WorkCentre, part: Partial<WorkCentre>) =>
    void write(`${PATH}/${c.id}`, 'PUT', {
      name: c.name,
      hourlyCost: c.hourlyCost,
      isActive: c.isActive,
      ...part,
    });
  const write = (path: string, method: 'POST' | 'PUT', body: object) =>
    save(async () => {
      await api(path, { method, body });
      list.reload();
    });

  return (
    <section className="t-panel" aria-label={tr('مراكز العمل')}>
      <div className="t-panel-h">
        <h2>{tr('مراكز العمل')}</h2>
      </div>
      <div className="t-panel-b" style={{ display: 'grid', gap: 12 }}>
        <FailureAlert failure={failure} />
        {(list.data ?? []).map((c) => (
          <div key={c.id} style={{ display: 'grid', gap: 6 }}>
            <div className="t-row">
              <b>{c.name}</b>
              {c.hourlyCost !== null ? (
                <span className="t-muted">{tr('تكلفة الساعة {rate}', { rate: c.hourlyCost })}</span>
              ) : null}
              {manage ? (
                <button
                  type="button"
                  className="t-btn t-btn-ghost t-btn-sm t-push"
                  disabled={busy}
                  onClick={() => change(c, { isActive: !c.isActive })}
                >
                  {c.isActive ? tr('إيقاف') : tr('تفعيل')}
                </button>
              ) : null}
            </div>
            {manage && c.isActive ? (
              <div className="t-row">
                <input
                  className="t-input t-num"
                  style={{ flex: '0 1 130px', width: 'auto' }}
                  inputMode="decimal"
                  dir="ltr"
                  aria-label={tr('ساعات العمل في اليوم: {name}', { name: c.name })}
                  placeholder={tr('ساعات اليوم')}
                  defaultValue={c.dailyHours ?? ''}
                  disabled={busy}
                  onBlur={(e) => {
                    const value = latin(e.target.value).trim();
                    if (value !== (c.dailyHours ?? '')) change(c, { dailyHours: value || null });
                  }}
                />
                <span role="group" aria-label={tr('أيام العمل: {name}', { name: c.name })}>
                  {DAYS.map((day, n) => (
                    <label key={day} style={{ marginInlineEnd: 8 }}>
                      <input
                        type="checkbox"
                        checked={c.workDays.includes(n)}
                        disabled={busy}
                        onChange={(e) =>
                          change(c, {
                            workDays: e.target.checked
                              ? [...c.workDays, n].sort()
                              : c.workDays.filter((d) => d !== n),
                          })
                        }
                      />{' '}
                      {tr(day)}
                    </label>
                  ))}
                </span>
                {(machines.data?.length ?? 0) > 0 ? (
                  <select
                    className="t-input"
                    style={{ flex: '1 1 180px', width: 'auto' }}
                    aria-label={tr('ماكينة المركز: {name}', { name: c.name })}
                    value={c.equipmentId ?? ''}
                    disabled={busy}
                    onChange={(e) => change(c, { equipmentId: e.target.value || null })}
                  >
                    <option value="">{tr('بلا ماكينة')}</option>
                    {machines.data!.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                ) : null}
              </div>
            ) : null}
          </div>
        ))}
        {manage ? (
          <div className="t-row">
            <input
              className="t-input"
              style={{ flex: '2 1 180px', width: 'auto' }}
              aria-label={tr('اسم مركز العمل')}
              placeholder={tr('اسم مركز العمل')}
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <input
              className="t-input t-num"
              style={{ flex: '1 1 110px', width: 'auto' }}
              inputMode="decimal"
              dir="ltr"
              aria-label={tr('تكلفة الساعة')}
              placeholder={tr('تكلفة الساعة')}
              value={rate}
              onChange={(e) => setRate(latin(e.target.value))}
            />
            <button
              type="button"
              className="t-btn t-btn-secondary"
              disabled={busy || !name.trim() || !PRICE_RE.test(rate)}
              onClick={() =>
                void write(PATH, 'POST', { name: name.trim(), hourlyCost: rate }).then((ok) => {
                  if (!ok) return;
                  setName('');
                  setRate('');
                })
              }
            >
              {tr('إضافة')}
            </button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
