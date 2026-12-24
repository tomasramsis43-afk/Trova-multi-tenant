'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { Messages, useAction, useLoad, useMoney } from '../sales/common';
import { Dialog, Loading } from '../ui';
import { SHOP, type Candidate } from './data';
import { tr } from '../../lib/i18n';

const MAX_PICK = 100;

/** Items not yet in the shop, several at a time. */
export function ItemPicker({
  onClose,
  onAdded,
}: {
  onClose: () => void;
  onAdded: (count: number) => void;
}) {
  const { money } = useMoney();
  const [input, setInput] = useState('');
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const { busy, error, run } = useAction();
  useEffect(() => {
    const t = window.setTimeout(() => setQ(input.trim()), 300);
    return () => window.clearTimeout(t);
  }, [input]);
  const list = useLoad(
    () => api<Candidate[]>(`${SHOP}/items${q ? `?q=${encodeURIComponent(q)}` : ''}`),
    `shop-items-${q}`,
  );

  function toggle(id: string, on: boolean) {
    setPicked((s) => {
      const next = new Set(s);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  return (
    <Dialog
      wide
      title={tr('إضافة أصناف للمتجر', undefined, 'do')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إلغاء')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={busy || !picked.size || picked.size > MAX_PICK}
            onClick={() =>
              void run(async () => {
                const r = await api<{ added: number }>(`${SHOP}/products`, {
                  method: 'POST',
                  body: { itemIds: [...picked] },
                });
                onAdded(r.added);
              })
            }
          >
            {tr('إضافة')}
            {picked.size ? ` (${picked.size})` : ''}
          </button>
        </>
      }
    >
      <Messages error={list.error ?? error} />
      <input
        className="t-input"
        type="search"
        aria-label={tr('بحث في الأصناف')}
        placeholder={tr('اسم الصنف أو رمزه')}
        value={input}
        onChange={(e) => setInput(e.target.value)}
      />
      {!list.data ? (
        list.error ? null : (
          <Loading />
        )
      ) : list.data.length ? (
        <ul className="t-list" style={{ maxHeight: '46vh', overflowY: 'auto' }}>
          {list.data.map((i) => (
            <li key={i.id}>
              <label className="t-check web-check-row">
                <input
                  type="checkbox"
                  checked={picked.has(i.id)}
                  onChange={(e) => toggle(i.id, e.target.checked)}
                />
                <span>
                  {i.nameAr} <span className="t-muted">{i.sku}</span>{' '}
                  {i.salePrice === null ? (
                    <span className="t-badge is-warn">{tr('بلا سعر')}</span>
                  ) : (
                    <span className="t-num">{money(i.salePriceGross ?? i.salePrice)}</span>
                  )}
                  {i.salePriceGross ? <span className="t-muted"> {tr('شامل الضريبة')}</span> : null}
                </span>
              </label>
            </li>
          ))}
        </ul>
      ) : (
        <p className="t-muted">
          {tr('لا توجد أصناف أخرى. أضف أصنافًا من')}{' '}
          <Link href="/inventory/items">{tr('الأصناف')}</Link>.
        </p>
      )}
    </Dialog>
  );
}
