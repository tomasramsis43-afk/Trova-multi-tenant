'use client';

import { add, compare, div, mul, sub } from '@trova/money';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '../../lib/api';
import { currencyLabel } from '../../lib/format';
import { today } from '../../lib/ledger';
import { MANUFACTURING_ERRORS } from '../../lib/messages/manufacturing';
import { can, canCompany } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { isQty, latin } from '../inventory/common';
import {
  FailureAlert,
  MFG,
  qty as shownQty,
  useMfgSave,
  type Options,
  type OrderDetail,
  type Recipe,
  type RecipeRow,
} from '../manufacturing/data';
import { money, Pending, useLoad } from '../purchases/common';
import { Dialog, Field, SelectField } from '../ui';
import { tr } from '../../lib/i18n';

interface Stock {
  itemId: string;
  warehouseId: string;
  qty: string;
}

/**
 * The factory's everyday job: what to make and how many; what it takes and costs shows at once,
 * and one button takes the materials out. The order's page finishes it.
 */
export function QuickOrder({ onClose, onMore }: { onClose: () => void; onMore?: () => void }) {
  const router = useRouter();
  const { access } = useSession();
  const currency = currencyLabel(access.company.baseCurrency);
  // A branch's right shows that branch's stock only: it would read the others as empty.
  const seeStock = canCompany(access, 'inventory.stock.view');
  const base = useLoad(
    async () => {
      const [options, recipes] = await Promise.all([
        api<Options>(`${MFG}/options`),
        api<RecipeRow[]>(`${MFG}/recipes`),
      ]);
      return {
        options,
        recipes: recipes.filter((r) => r.kind === 'produce' && r.isActive),
      };
    },
    '',
    MANUFACTURING_ERRORS,
  );
  const [recipeId, setRecipeId] = useState('');
  const [quantity, setQuantity] = useState('');
  const [picked, setWarehouse] = useState('');
  const [made, setMade] = useState<string | null>(null);
  const [date, setDate] = useState(today());

  const recipes = base.data?.recipes ?? [];
  const warehouses = base.data?.options.warehouses ?? [];
  const chosen = recipeId || (recipes.length === 1 ? recipes[0]!.id : '');
  const warehouseId = picked || warehouses[0]?.id || '';
  const detail = useLoad(
    async () =>
      chosen
        ? {
            id: chosen,
            warehouseId,
            recipe: await api<Recipe>(`${MFG}/recipes/${chosen}`),
            stock: seeStock
              ? await api<Stock[]>(`/v1/inventory/stock?warehouseId=${warehouseId}`)
              : null,
          }
        : null,
    `${chosen}|${warehouseId}`,
    MANUFACTURING_ERRORS,
  );
  const recipe =
    detail.data && detail.data.id === chosen && detail.data.warehouseId === warehouseId
      ? detail.data.recipe
      : null;
  const amount = latin(quantity);
  const ready = Boolean(recipe && date && isQty(amount) && compare(amount, '0') > 0);
  const times = (perBatch: string) => div(mul(perBatch, amount), recipe!.outputQty, 4, 'up');
  const lines = ready
    ? recipe!.lines.map((l) => {
        const need = times(l.baseQty);
        const onHand = detail.data!.stock
          ? (detail.data!.stock.find((s) => s.itemId === l.itemId)?.qty ?? '0')
          : null;
        return {
          ...l,
          need,
          short: onHand !== null && compare(need, onHand) > 0 ? sub(need, onHand) : null,
          value: l.unitCost === null ? null : mul(need, l.unitCost),
        };
      })
    : [];
  const short = lines.some((l) => l.short !== null);
  const total = ready && recipe!.unitCost !== null ? mul(recipe!.unitCost, amount) : null;
  const materials = lines.every((l) => l.value !== null)
    ? add('0', ...lines.map((l) => l.value!))
    : null;
  // A batch or serial number is picked on the order's page.
  const tracked = lines.some((l) => l.tracking !== 'none');
  const { busy, failure, save } = useMfgSave(
    new Map((recipe?.lines ?? []).map((l) => [l.itemId, l.nameAr])),
  );

  const open = (id: string) => router.push(`/manufacturing/orders/${id}`);
  function submit(start: boolean) {
    if (!ready || busy) return;
    void save(async () => {
      const order = await api<{ id: string }>(`${MFG}/orders`, {
        method: 'POST',
        body: {
          itemId: recipe!.item.id,
          plannedQty: amount,
          warehouseId,
          outputWarehouseId: warehouseId,
          plannedDate: date,
        },
      });
      setMade(order.id);
      if (start) {
        const planned = await api<OrderDetail>(`${MFG}/orders/${order.id}`);
        await api(`${MFG}/orders/${order.id}/start`, {
          method: 'POST',
          body: {
            date: today(),
            materials: planned.materials.map((m) => ({ itemId: m.itemId, qty: m.plannedQty })),
          },
        });
      }
      open(order.id);
    });
  }

  return (
    <Dialog
      wide
      title={tr('أمر إنتاج')}
      onClose={onClose}
      footer={
        made ? (
          <button type="button" className="t-btn t-btn-primary" onClick={() => open(made)}>
            {tr('افتح الأمر')}
          </button>
        ) : (
          <>
            {!tracked && !short ? (
              <button
                type="button"
                className="t-btn t-btn-primary"
                disabled={busy || !ready}
                onClick={() => submit(true)}
              >
                {tr('بدء الإنتاج', undefined, 'do')}
              </button>
            ) : null}
            <button
              type="button"
              className={`t-btn ${tracked || short ? 't-btn-primary' : 't-btn-secondary'}`}
              disabled={busy || !ready}
              onClick={() => submit(false)}
            >
              {tr('حفظ بدون بدء')}
            </button>
            <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
              {tr('إغلاق')}
            </button>
          </>
        )
      }
    >
      <FailureAlert failure={failure} />
      {!base.data ? (
        <Pending error={base.error} retry={base.reload} />
      ) : recipes.length === 0 ? (
        <p>
          {tr('يحتاج أمر الإنتاج إلى قائمة مكونات تحدد المواد الخام للمنتج.')}{' '}
          <Link href="/manufacturing/recipes/new">{tr('أنشئ أول قائمة مكونات')}</Link>
        </p>
      ) : (
        <div className="t-stack">
          <SelectField
            label={tr('المنتج')}
            value={chosen}
            onChange={(e) => setRecipeId(e.target.value)}
          >
            <option value="">{tr('اختر منتجًا له قائمة مكونات')}</option>
            {recipes.map((r) => (
              <option key={r.id} value={r.id}>
                {r.item.nameAr}
              </option>
            ))}
          </SelectField>
          <Field
            label={tr('الكمية المطلوبة')}
            inputMode="decimal"
            dir="ltr"
            value={quantity}
            onChange={(e) => setQuantity(latin(e.target.value))}
          />
          <Field
            label={tr('التاريخ المخطط')}
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
          {warehouses.length > 1 ? (
            <SelectField
              label={tr('المستودع')}
              value={warehouseId}
              onChange={(e) => setWarehouse(e.target.value)}
            >
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </SelectField>
          ) : null}
          {detail.error ? <Pending error={detail.error} retry={detail.reload} /> : null}
          {lines.length ? (
            <ul className="t-rows">
              {lines.map((l) => (
                <li key={l.itemId}>
                  <span className="t-grow">
                    <b>{l.nameAr}</b>
                    <small>
                      {shownQty(l.need)} {l.baseUnit}
                    </small>
                  </span>
                  {l.short !== null ? (
                    <span className="t-badge is-warn">
                      {tr('ناقص {qty}', { qty: shownQty(l.short) })}
                    </span>
                  ) : null}
                  {l.value !== null ? (
                    <b className="t-num">{money(l.value, access.company.baseCurrency)}</b>
                  ) : null}
                </li>
              ))}
              {total !== null && materials !== null && compare(total, materials) > 0 ? (
                <li>
                  <span className="t-grow">
                    <b>{tr('أجور ومصروفات')}</b>
                  </span>
                  <b className="t-num">
                    {money(sub(total, materials), access.company.baseCurrency)}
                  </b>
                </li>
              ) : null}
            </ul>
          ) : null}
          {total !== null ? (
            <p>
              <b>
                {tr('تكلفة الأمر {total} {currency}', {
                  total: money(total, access.company.baseCurrency),
                  currency,
                })}
              </b>
              <br />
              <small className="t-muted">
                {tr('القطعة الواحدة بـ {cost}', {
                  cost: money(recipe!.unitCost!, access.company.baseCurrency),
                })}
              </small>
            </p>
          ) : null}
          {short && access.modules.includes('purchases') && can(access, 'purchases.orders.view') ? (
            <Link href="/purchases/orders">{tr('اطلب الناقص')}</Link>
          ) : null}
          {onMore && !made ? (
            <button type="button" className="t-linkbtn" onClick={onMore}>
              {tr('خيارات أكثر')}
            </button>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}
