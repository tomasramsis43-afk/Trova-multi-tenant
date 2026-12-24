'use client';

import { useState } from 'react';
import { shelfPrice } from '../../lib/pos/sale';
import { useMoney } from '../sales/common';
import { Alert, Dialog, Field } from '../ui';
import type { MenuItem, OptionGroup } from './data';
import { Stepper } from './stepper';
import { tr } from '../../lib/i18n';

const needs = (g: OptionGroup) => {
  if (g.minChoices === g.maxChoices) return tr('اختر {n}', { n: g.minChoices });
  if (g.minChoices === 0) return tr('اختياري، حتى {max}', { max: g.maxChoices });
  return tr('من {min} إلى {max}', { min: g.minChoices, max: g.maxChoices });
};

/** An item with choices: how many, which choices, and a note for the kitchen. */
export function OptionsDialog({
  item,
  groups,
  busy,
  error,
  onAdd,
  onClose,
}: {
  item: MenuItem;
  groups: OptionGroup[];
  busy: boolean;
  error: string | null;
  onAdd: (qty: number, optionIds: string[], note: string) => void;
  onClose: () => void;
}) {
  const { money, currency } = useMoney();
  const [qty, setQty] = useState(1);
  const [note, setNote] = useState('');
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const count = (g: OptionGroup) => picked[g.id]?.length ?? 0;
  const valid = groups.every((g) => count(g) >= g.minChoices && count(g) <= g.maxChoices);

  function toggle(g: OptionGroup, id: string) {
    setPicked((p) => {
      const now = p[g.id] ?? [];
      if (now.includes(id)) return { ...p, [g.id]: now.filter((x) => x !== id) };
      // One choice only: the new one takes the old one's place.
      if (g.maxChoices === 1) return { ...p, [g.id]: [id] };
      if (now.length >= g.maxChoices) return p;
      return { ...p, [g.id]: [...now, id] };
    });
  }

  return (
    <Dialog
      wide
      title={item.name}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('تراجع')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-primary t-btn-lg"
            disabled={!valid || busy}
            aria-busy={busy}
            onClick={() =>
              onAdd(
                qty,
                groups.flatMap((g) => picked[g.id] ?? []),
                note.trim(),
              )
            }
          >
            {tr('إضافة للطلب')}
          </button>
        </>
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {groups.map((g) => (
        <fieldset key={g.id} className="rs-group">
          <legend>
            {g.name} <span className="t-muted">({needs(g)})</span>
          </legend>
          <div className="rs-choices">
            {g.options.map((o) => (
              <button
                key={o.id}
                type="button"
                className="rs-choice"
                aria-pressed={picked[g.id]?.includes(o.id) ?? false}
                disabled={o.soldOut}
                onClick={() => toggle(g, o.id)}
              >
                <span>{o.name}</span>
                {o.soldOut ? (
                  <small>{tr('خلص')}</small>
                ) : o.itemId && o.unitPrice ? (
                  <small className="t-num">
                    +{money(shelfPrice({ ...o, unitPrice: o.unitPrice }, currency))}
                  </small>
                ) : null}
              </button>
            ))}
          </div>
        </fieldset>
      ))}
      <Stepper label={item.name} value={qty} min={1} max={999} onChange={setQty} />
      <Field
        label={tr('ملاحظة للمطبخ (اختياري)')}
        maxLength={200}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
    </Dialog>
  );
}
