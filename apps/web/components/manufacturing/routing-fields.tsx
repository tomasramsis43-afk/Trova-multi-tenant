'use client';

import { api } from '../../lib/api';
import { MANUFACTURING_ERRORS } from '../../lib/messages/manufacturing';
import { tr } from '../../lib/i18n';
import { latin, PRICE_RE, QTY_RE } from '../inventory/common';
import { useLoad } from '../purchases/common';
import { MFG, type Material, type RecipeByProduct, type RecipeStep, type WorkCentre } from './data';

export const MINUTES_RE = /^\d{1,8}(\.\d{1,2})?$/;

export function routingOk(steps: RecipeStep[], byProducts: RecipeByProduct[]): boolean {
  return (
    steps.every((s) => s.name.trim() && s.workCentreId && MINUTES_RE.test(s.minutes)) &&
    byProducts.every(
      (b) =>
        b.itemId && QTY_RE.test(b.qty) && /[1-9]/.test(b.qty) && PRICE_RE.test(b.unitValue ?? ''),
    )
  );
}

const cell = (grow: number) => ({ flex: `${grow} 1 120px`, width: 'auto' });

/** A recipe's routing steps and by-products. */
export function RoutingFields({
  materials,
  steps,
  setSteps,
  byProducts,
  setByProducts,
}: {
  materials: Material[];
  steps: RecipeStep[];
  setSteps: (s: RecipeStep[]) => void;
  byProducts: RecipeByProduct[];
  setByProducts: (b: RecipeByProduct[]) => void;
}) {
  const centres = useLoad(
    () => api<WorkCentre[]>(`${MFG}/settings/work-centres`),
    'centres',
    MANUFACTURING_ERRORS,
  );
  const step = (i: number, next: Partial<RecipeStep>) =>
    setSteps(steps.map((s, at) => (at === i ? { ...s, ...next } : s)));
  const by = (i: number, next: Partial<RecipeByProduct>) =>
    setByProducts(byProducts.map((b, at) => (at === i ? { ...b, ...next } : b)));
  return (
    <>
      <section className="t-panel" aria-label={tr('خطوات التشغيل')}>
        <div className="t-panel-h">
          <h2>{tr('خطوات التشغيل')}</h2>
        </div>
        <div className="t-panel-b" style={{ display: 'grid', gap: 12 }}>
          <p className="t-muted">
            {tr('عند وجود خطوات تُحسب الأجور من وقتها وتكلفة ساعة مركز العمل بدل المبلغ الثابت.')}
          </p>
          {steps.map((s, i) => (
            <div key={i} className="t-row">
              <input
                className="t-input"
                style={cell(3)}
                aria-label={tr('اسم الخطوة {n}', { n: i + 1 })}
                placeholder={tr('اسم الخطوة')}
                maxLength={100}
                value={s.name}
                onChange={(e) => step(i, { name: e.target.value })}
              />
              <select
                className="t-select"
                style={cell(2)}
                aria-label={tr('مركز العمل {n}', { n: i + 1 })}
                value={s.workCentreId}
                onChange={(e) => step(i, { workCentreId: e.target.value })}
              >
                <option value="">{tr('اختر مركز العمل')}</option>
                {(centres.data ?? [])
                  .filter((c) => c.isActive || c.id === s.workCentreId)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </select>
              <input
                className="t-input t-num"
                style={cell(1)}
                inputMode="decimal"
                dir="ltr"
                aria-label={tr('دقائق الخطوة {n}', { n: i + 1 })}
                placeholder={tr('الدقائق')}
                value={s.minutes}
                onChange={(e) => step(i, { minutes: latin(e.target.value) })}
              />
              <button
                type="button"
                className="t-btn t-btn-ghost t-btn-sm"
                onClick={() => setSteps(steps.filter((_, at) => at !== i))}
              >
                {tr('حذف')}
              </button>
            </div>
          ))}
          <button
            type="button"
            className="t-btn t-btn-secondary"
            style={{ justifySelf: 'start' }}
            onClick={() => setSteps([...steps, { name: '', workCentreId: '', minutes: '' }])}
          >
            {tr('إضافة خطوة')}
          </button>
        </div>
      </section>
      <section className="t-panel" aria-label={tr('المنتجات الثانوية')}>
        <div className="t-panel-h">
          <h2>{tr('المنتجات الثانوية')}</h2>
        </div>
        <div className="t-panel-b" style={{ display: 'grid', gap: 12 }}>
          {byProducts.map((b, i) => (
            <div key={i} className="t-row">
              <select
                className="t-select"
                style={cell(3)}
                aria-label={tr('المنتج الثانوي {n}', { n: i + 1 })}
                value={b.itemId}
                onChange={(e) => by(i, { itemId: e.target.value })}
              >
                <option value="">{tr('اختر صنفًا')}</option>
                {materials
                  .filter((m) => m.tracking === 'none')
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.sku} {m.nameAr}
                    </option>
                  ))}
              </select>
              <input
                className="t-input t-num"
                style={cell(1)}
                inputMode="decimal"
                dir="ltr"
                aria-label={tr('كمية المنتج الثانوي {n}', { n: i + 1 })}
                placeholder={tr('الكمية')}
                value={b.qty}
                onChange={(e) => by(i, { qty: latin(e.target.value) })}
              />
              <input
                className="t-input t-num"
                style={cell(1)}
                inputMode="decimal"
                dir="ltr"
                aria-label={tr('قيمة الوحدة {n}', { n: i + 1 })}
                placeholder={tr('قيمة الوحدة')}
                value={b.unitValue ?? ''}
                onChange={(e) => by(i, { unitValue: latin(e.target.value) })}
              />
              <button
                type="button"
                className="t-btn t-btn-ghost t-btn-sm"
                onClick={() => setByProducts(byProducts.filter((_, at) => at !== i))}
              >
                {tr('حذف')}
              </button>
            </div>
          ))}
          <button
            type="button"
            className="t-btn t-btn-secondary"
            style={{ justifySelf: 'start' }}
            onClick={() => setByProducts([...byProducts, { itemId: '', qty: '', unitValue: '' }])}
          >
            {tr('إضافة منتج ثانوي')}
          </button>
        </div>
      </section>
    </>
  );
}
