'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { latin } from '../inventory/common';
import { BranchPicker } from '../restaurant/branch-picker';
import { R, useBranch, type Area } from '../restaurant/data';
import { Messages, useAction } from '../sales/common';
import { Field, Loading } from '../ui';
import { tr } from '../../lib/i18n';

const MOST = 60;
const SEATS = 4;

/** The tables of the dining room in one go: how many, numbered from one. */
export function QuickTables({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const { branches, branchId, choose, error: branchError } = useBranch();
  const [count, setCount] = useState('6');
  const { busy, error, run } = useAction();
  const n = /^\d{1,3}$/.test(count) ? Number(count) : 0;
  const valid = n >= 1 && n <= MOST;

  function save() {
    if (!valid || !branchId || busy) return;
    void run(async () => {
      const floor = await api<{ areas: Area[] }>(`${R}/floor?branchId=${branchId}`);
      const name = tr('الصالة');
      const area =
        floor.areas.find((a) => a.name === name) ??
        floor.areas[0] ??
        (await api<{ id: string }>(`${R}/areas`, { method: 'POST', body: { branchId, name } }));
      // A second try fills in only the numbers that are missing; one switched off comes back.
      const taken = new Map(floor.areas.flatMap((a) => a.tables.map((t) => [t.name, t])));
      for (let i = 1; i <= n; i++) {
        const had = taken.get(String(i));
        if (had) {
          if (!had.isActive) {
            await api(`${R}/tables/${had.id}`, { method: 'PATCH', body: { isActive: true } });
          }
          continue;
        }
        await api(`${R}/tables`, {
          method: 'POST',
          body: { areaId: area.id, name: String(i), seats: SEATS },
        });
      }
      onDone();
    });
  }

  if (!branches && !branchError) return <Loading />;
  return (
    <form
      className="t-stack"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <Messages error={branchError ?? error} />
      <BranchPicker branches={branches} value={branchId} onChange={choose} />
      <Field
        label={tr('كم طاولة عندك؟')}
        inputMode="numeric"
        readOnly={busy}
        value={count}
        onChange={(e) => setCount(latin(e.target.value))}
      />
      <p className="t-hint">{tr('بأربعة مقاعد لكل طاولة، وتغيّرها من شاشة الطاولات.')}</p>
      <div className="t-row">
        <button
          type="submit"
          className="t-btn t-btn-primary"
          disabled={busy || !valid || !branchId}
        >
          {tr('أضف الطاولات')}
        </button>
        <button type="button" className="t-btn t-btn-ghost" onClick={onCancel}>
          {tr('إغلاق')}
        </button>
      </div>
    </form>
  );
}
