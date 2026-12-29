'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api } from '../../lib/api';
import { today } from '../../lib/ledger';
import { MANUFACTURING_ERRORS } from '../../lib/messages/manufacturing';
import { tr } from '../../lib/i18n';
import { useLoad } from '../purchases/common';
import { Dialog } from '../ui';
import { FailureAlert, MFG, qty, useMfgSave } from './data';

interface Shortages {
  warehouseId: string;
  lines: {
    itemId: string;
    nameAr: string;
    required: string;
    onHand: string;
    inProduction: string;
    missing: string;
  }[];
}

/** What a sales order lacks of the products that have a recipe, one production order each. */
export function ProduceForOrder({ salesOrderId }: { salesOrderId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="t-btn t-btn-secondary" onClick={() => setOpen(true)}>
        {tr('أمر إنتاج للناقص')}
      </button>
      {open ? <Suggest salesOrderId={salesOrderId} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function Suggest({ salesOrderId, onClose }: { salesOrderId: string; onClose: () => void }) {
  const data = useLoad(
    () => api<Shortages>(`${MFG}/sales-orders/${salesOrderId}/shortages`),
    salesOrderId,
    MANUFACTURING_ERRORS,
  );
  const [made, setMade] = useState<Record<string, { id: string; number: string }>>({});
  const { busy, failure, save } = useMfgSave();
  return (
    <Dialog
      wide
      title={tr('أمر إنتاج للناقص')}
      onClose={onClose}
      footer={
        <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
          {tr('إغلاق')}
        </button>
      }
    >
      <FailureAlert failure={failure} />
      {data.error ? <p className="t-error">{data.error}</p> : null}
      {data.data && !data.data.lines.length ? (
        <p>{tr('لا توجد في الأمر أصناف لها قائمة مكونات للإنتاج.')}</p>
      ) : null}
      {data.data?.lines.map((l) => (
        <div key={l.itemId} className="t-row">
          <span>
            <b>{l.nameAr}</b>{' '}
            <span className="t-muted">
              {tr('المطلوب {a} · المتاح {b} · قيد الإنتاج {c}', {
                a: qty(l.required),
                b: qty(l.onHand),
                c: qty(l.inProduction),
              })}
            </span>
          </span>
          <span className="t-push">
            {made[l.itemId] ? (
              <Link href={`/manufacturing/orders/${made[l.itemId]!.id}`}>
                {made[l.itemId]!.number}
              </Link>
            ) : /[1-9]/.test(l.missing) ? (
              <button
                type="button"
                className="t-btn t-btn-primary t-btn-sm"
                disabled={busy}
                onClick={() =>
                  void save(async () => {
                    const order = await api<{ id: string; number: string }>(`${MFG}/orders`, {
                      method: 'POST',
                      body: {
                        itemId: l.itemId,
                        plannedQty: l.missing,
                        warehouseId: data.data!.warehouseId,
                        plannedDate: today(),
                        salesOrderId,
                      },
                    });
                    setMade((all) => ({ ...all, [l.itemId]: order }));
                  })
                }
              >
                {tr('إنشاء أمر بـ {qty}', { qty: qty(l.missing) })}
              </button>
            ) : (
              <span className="t-badge is-ok">{tr('لا ناقص')}</span>
            )}
          </span>
        </div>
      ))}
    </Dialog>
  );
}
