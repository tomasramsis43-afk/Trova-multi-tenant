'use client';

import { api } from '../../lib/api';
import { useMoney } from '../sales/common';
import { Alert } from '../ui';
import { R, useRun, type Menu, type MenuItem } from './data';
import { tr } from '../../lib/i18n';

/**
 * The menu by section, with the «خلص» switch. Priced options have their own switch too: their
 * item may not be on the menu.
 */
export function MenuItems({
  menu,
  branchId,
  onEdit,
  onChanged,
}: {
  menu: Menu;
  branchId: string;
  /** Left out when the user may only mark what ran out. */
  onEdit?: (item: MenuItem, sectionId: string) => void;
  onChanged: () => void;
}) {
  const { money } = useMoney();
  const { busy, error, run } = useRun();
  const toggle = (itemId: string, soldOut: boolean) =>
    void run(() =>
      api(`${R}/sold-out`, { method: 'PUT', body: { branchId, itemId, soldOut } }),
    ).then(onChanged);
  const listed = new Set(menu.sections.flatMap((s) => s.items.map((i) => i.itemId)));
  const extras = [
    ...new Map(
      menu.groups
        .flatMap((g) => g.options)
        .filter((o) => o.itemId && !listed.has(o.itemId))
        .map((o) => [o.itemId!, o]),
    ).values(),
  ];

  const soldSwitch = (itemId: string, name: string, soldOut: boolean) => (
    <label className="t-check rs-touch">
      <input
        type="checkbox"
        aria-label={tr('{name}: نفد', { name })}
        checked={soldOut}
        disabled={busy}
        onChange={(e) => toggle(itemId, e.target.checked)}
      />
      {tr('نفد')}
    </label>
  );

  return (
    <section className="t-panel" aria-label={tr('أصناف القائمة')}>
      <div className="t-panel-h">
        <h2>{tr('أصناف القائمة')}</h2>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {menu.sections.map((s) => (
        <div key={s.id} className="rs-block">
          <h3>{s.name}</h3>
          {s.items.length ? (
            <ul className="t-list">
              {s.items.map((i) => (
                <li key={i.id} className="t-list-row rs-name-row">
                  <div className="rs-grow">
                    <b>{i.name}</b>
                    <div className="t-muted">
                      <span className="t-num">
                        {i.unitPrice === null ? '' : money(i.priceWithTax ?? i.unitPrice)}
                      </span>
                      {i.sellable ? null : (
                        <span className="t-badge is-warn">{tr('غير متاح للبيع')}</span>
                      )}
                    </div>
                  </div>
                  {soldSwitch(i.itemId, i.name, i.soldOut)}
                  {onEdit ? (
                    <button
                      type="button"
                      className="t-btn t-btn-ghost rs-touch"
                      aria-label={tr('تعديل {name}', { name: i.name })}
                      onClick={() => onEdit(i, s.id)}
                    >
                      {tr('تعديل')}
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="t-muted">{tr('لا توجد أصناف في هذا القسم.')}</p>
          )}
        </div>
      ))}
      {extras.length ? (
        <div className="rs-block">
          <h3>{tr('إضافات بسعر')}</h3>
          <ul className="t-list">
            {extras.map((o) => (
              <li key={o.itemId} className="t-list-row rs-name-row">
                <span className="rs-grow">{o.name}</span>
                {soldSwitch(o.itemId!, o.name, o.soldOut ?? false)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {menu.sections.length ? null : (
        <p className="rs-empty">{tr('لا توجد أقسام في القائمة بعد.')}</p>
      )}
    </section>
  );
}
