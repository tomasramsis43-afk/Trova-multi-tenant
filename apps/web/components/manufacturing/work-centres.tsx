'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { MANUFACTURING_ERRORS } from '../../lib/messages/manufacturing';
import { tr } from '../../lib/i18n';
import { latin, PRICE_RE } from '../inventory/common';
import { useLoad } from '../purchases/common';
import { FailureAlert, MFG, useMfgAccess, useMfgSave, type WorkCentre } from './data';

const PATH = `${MFG}/settings/work-centres`;

export function WorkCentres() {
  const { may } = useMfgAccess();
  const manage = may('settings.manage') && may('costs.view');
  const list = useLoad(() => api<WorkCentre[]>(PATH), 'work-centres', MANUFACTURING_ERRORS);
  const [name, setName] = useState('');
  const [rate, setRate] = useState('');
  const { busy, failure, save } = useMfgSave();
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
          <div key={c.id} className="t-row">
            <b>{c.name}</b>
            {c.hourlyCost !== null ? (
              <span className="t-muted">{tr('تكلفة الساعة {rate}', { rate: c.hourlyCost })}</span>
            ) : null}
            {manage ? (
              <button
                type="button"
                className="t-btn t-btn-ghost t-btn-sm t-push"
                disabled={busy}
                onClick={() =>
                  void write(`${PATH}/${c.id}`, 'PUT', {
                    name: c.name,
                    hourlyCost: c.hourlyCost,
                    isActive: !c.isActive,
                  })
                }
              >
                {c.isActive ? tr('إيقاف') : tr('تفعيل')}
              </button>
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
