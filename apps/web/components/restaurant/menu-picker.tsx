'use client';

import { useState } from 'react';
import { normalize } from '../../lib/nav';
import { shelfPrice } from '../../lib/pos/sale';
import { Segments, useMoney } from '../sales/common';
import type { Menu, MenuItem } from './data';
import { tr } from '../../lib/i18n';

/** Sections as tabs; a search looks through all of them. */
export function MenuPicker({
  menu,
  disabled,
  onPick,
}: {
  menu: Menu;
  disabled: boolean;
  onPick: (item: MenuItem) => void;
}) {
  const { money, currency } = useMoney();
  const [sectionId, setSectionId] = useState('');
  const [query, setQuery] = useState('');
  const sections = menu.sections.filter((s) => s.items.length);
  const section = sections.find((s) => s.id === sectionId) ?? sections[0];
  const q = normalize(query);
  const items = q
    ? sections.flatMap((s) => s.items).filter((i) => normalize(`${i.name} ${i.sku}`).includes(q))
    : (section?.items ?? []);

  return (
    <section className="t-panel rs-menu" aria-label={tr('قائمة الطعام')}>
      <div className="rs-menu-head">
        <input
          type="search"
          className="t-input"
          aria-label={tr('بحث في القائمة')}
          placeholder={tr('بحث في القائمة')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {!q && sections.length > 1 ? (
          <div className="rs-tabs">
            <Segments
              label={tr('الأقسام')}
              value={section!.id}
              options={sections.map((s) => [s.id, s.name])}
              onChange={setSectionId}
            />
          </div>
        ) : null}
      </div>
      {items.length ? (
        <div className="rs-items">
          {items.map((i) => (
            <button
              type="button"
              className="rs-item"
              key={i.id}
              disabled={disabled || i.soldOut || !i.sellable}
              onClick={() => onPick(i)}
            >
              <b>{i.name}</b>
              {i.soldOut ? (
                <span className="t-badge is-bad">{tr('خلص')}</span>
              ) : !i.sellable ? (
                <span className="t-badge is-warn">{tr('غير متاح للبيع')}</span>
              ) : (
                <span className="rs-price t-num">
                  {money(shelfPrice({ ...i, unitPrice: i.unitPrice! }, currency))}
                </span>
              )}
            </button>
          ))}
        </div>
      ) : (
        <p className="rs-empty">
          {q ? tr('لا يوجد صنف بهذا الاسم') : tr('لا توجد أصناف في القائمة')}
        </p>
      )}
    </section>
  );
}
