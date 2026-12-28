'use client';

import { shelfPrice } from '../../lib/pos/sale';
import { sameDrugs, stockOf, type CatalogItem } from '../../lib/pos/cart';
import { isExpired, lotsLeft, unitsOf } from '../../lib/pos/lots';
import type { StoredSale } from '../../lib/pos/store';
import { tr } from '../../lib/i18n';
import { formatAmount } from '../../lib/format';
import { Dialog } from '../ui';

/** Other medicines with the same active ingredient, as this till last fetched them. */
export function AlternativesDialog({
  item,
  catalog,
  sales,
  since,
  cart,
  currency,
  onPick,
  onClose,
}: {
  item: CatalogItem;
  catalog: CatalogItem[];
  sales: StoredSale[];
  since: number;
  cart: Parameters<typeof lotsLeft>[3];
  currency: string;
  onPick: (item: CatalogItem) => void;
  onClose: () => void;
}) {
  const left = (i: CatalogItem) =>
    stockOf(
      lotsLeft(i, sales, since, cart)
        .filter((l) => !isExpired(l))
        .map(unitsOf),
    );
  const list = sameDrugs(catalog, item)
    .map((i) => ({ item: i, qty: i.tracking === 'batch' ? left(i) : null }))
    .sort((a, b) => Number(b.qty !== 0) - Number(a.qty !== 0));
  return (
    <Dialog
      title={tr('بدائل {name}', { name: item.nameAr })}
      onClose={onClose}
      footer={
        <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
          {tr('إغلاق')}
        </button>
      }
    >
      {list.length ? (
        <div className="pos-lines pos-receipt-list">
          {list.map(({ item: i, qty }) => (
            <button
              type="button"
              key={i.id}
              className="pos-receipt-row"
              disabled={qty === 0}
              onClick={() => onPick(i)}
            >
              <span>
                <b>{i.nameAr}</b>
                <small className="pos-muted">
                  {' '}
                  {[i.drug?.strength, i.drug?.form].filter(Boolean).join(' · ')}
                </small>
              </span>
              <span className="pos-muted t-num">
                {qty === null ? '' : tr('متوفر {n}', { n: qty })}
              </span>
              <b className="t-num">{formatAmount(shelfPrice(i, currency))}</b>
            </button>
          ))}
        </div>
      ) : (
        <p className="pos-empty">{tr('مفيش بديل بنفس المادة الفعالة')}</p>
      )}
    </Dialog>
  );
}
