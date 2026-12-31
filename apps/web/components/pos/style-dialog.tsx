'use client';

import { formatAmount } from '../../lib/format';
import { tr } from '../../lib/i18n';
import type { CatalogItem, ModelStyle } from '../../lib/pos/cart';
import { shelfPrice } from '../../lib/pos/sale';
import { Dialog } from '../ui';

/** The sizes and colours of one model, as the grid the cashier picks from. */
export function StyleDialog({
  style,
  items,
  currency,
  onPick,
  onClose,
}: {
  style: ModelStyle;
  /** Every item of the model in the till's catalogue. */
  items: CatalogItem[];
  currency: string;
  onPick: (item: CatalogItem) => void;
  onClose: () => void;
}) {
  // A style of one kind only has one row or one column.
  const sizes: (string | null)[] = style.sizes.length ? style.sizes : [null];
  const colors: (string | null)[] = style.colors.length ? style.colors : [null];
  const find = (size: string | null, color: string | null) =>
    items.find((i) => (i.size ?? null) === size && (i.color ?? null) === color);
  return (
    <Dialog
      title={style.nameAr}
      onClose={onClose}
      wide
      footer={
        <button type="button" className="t-btn t-btn-secondary" onClick={onClose}>
          {tr('رجوع')}
        </button>
      }
    >
      <div className="t-tablewrap">
        <table className="t-table">
          <thead>
            <tr>
              <th>{style.colors.length ? tr('اللون') : ''}</th>
              {sizes.map((s) => (
                <th key={s ?? ''}>{s ?? ''}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {colors.map((c) => (
              <tr key={c ?? ''}>
                <th scope="row">{c ?? ''}</th>
                {sizes.map((s) => {
                  const item = find(s, c);
                  return (
                    <td key={s ?? ''}>
                      {item ? (
                        <button
                          type="button"
                          className="t-btn t-btn-secondary t-btn-sm"
                          aria-label={item.nameAr}
                          onClick={() => onPick(item)}
                        >
                          <span className="t-num">{formatAmount(shelfPrice(item, currency))}</span>
                        </button>
                      ) : (
                        <span className="t-muted">—</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Dialog>
  );
}
