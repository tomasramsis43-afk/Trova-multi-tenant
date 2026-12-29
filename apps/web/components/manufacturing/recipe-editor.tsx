'use client';

import { compare } from '@trova/money';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useId, useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { formatAmount } from '../../lib/format';
import { MANUFACTURING_ERRORS } from '../../lib/messages/manufacturing';
import { isQty, latin, PRICE_RE } from '../inventory/common';
import { ConfirmDialog, grid, money, Pending, useLoad } from '../purchases/common';
import { Alert, Field, SelectField, SubmitButton } from '../ui';
import {
  FailureAlert,
  KIND,
  MFG,
  qty,
  useMfgAccess,
  useMfgSave,
  type Candidates,
  type Material,
  type Recipe,
} from './data';
import { tr } from '../../lib/i18n';
import { routingOk, RoutingFields } from './routing-fields';

interface Line {
  key: number;
  itemId: string;
  qty: string;
  unit: string;
  wastePct: string;
}

/** A recipe line may carry 6 decimals, and waste stays below the whole. */
const lineQtyOk = (v: string) => /^\d{1,10}(\.\d{1,6})?$/.test(v) && compare(v, '0') > 0;
const wasteOk = (v: string) => !v || /^\d{1,2}(\.\d{1,2})?$/.test(v);

export function RecipeEditor({ id }: { id?: string }) {
  const { may } = useMfgAccess();
  const manage = may('recipes.manage');
  const recipe = useLoad(
    () => (id ? api<Recipe>(`${MFG}/recipes/${id}`) : Promise.resolve(null)),
    id ?? 'new',
    MANUFACTURING_ERRORS,
  );
  const choices = useLoad(
    () => (manage ? api<Candidates>(`${MFG}/recipes/candidates`) : Promise.resolve(null)),
    String(manage),
    MANUFACTURING_ERRORS,
  );
  const [notice, setNotice] = useState<string | null>(null);

  if (!manage && !id) {
    return <Alert tone="warn" title={tr('ليست لديك صلاحية إضافة قوائم المكونات.')} />;
  }
  if ((id && !recipe.data) || (manage && !choices.data)) {
    return (
      <Pending
        error={recipe.error ?? choices.error}
        retry={() => {
          recipe.reload();
          choices.reload();
        }}
      />
    );
  }
  const data = recipe.data;

  return (
    <>
      <div className="t-ph">
        <div>
          <p>
            <Link href="/manufacturing/recipes">{tr('قوائم المكونات')}</Link>
          </p>
          <h1>{data ? data.item.nameAr : tr('قائمة مكونات جديدة')}</h1>
          {data ? (
            <p>
              <span className={`t-badge ${KIND[data.kind].tone}`}>{tr(KIND[data.kind].text)}</span>
            </p>
          ) : null}
        </div>
      </div>
      {notice ? <Alert tone="info" title={notice} /> : null}
      {data ? <CostSummary recipe={data} /> : null}
      {manage ? (
        <Form
          recipe={data}
          choices={choices.data!}
          onSaved={() => {
            setNotice(tr('حُفظت قائمة المكونات.'));
            recipe.reload();
          }}
        />
      ) : data ? (
        <ReadOnly recipe={data} />
      ) : null}
    </>
  );
}

function CostSummary({ recipe }: { recipe: Recipe }) {
  const { access, may } = useMfgAccess();
  const currency = access.company.baseCurrency;
  if (!may('costs.view')) return null;
  const facts: [string, string | null][] = [
    [
      tr('تكلفة الدفعة ({outputQty} {baseUnit})', {
        outputQty: qty(recipe.outputQty),
        baseUnit: recipe.item.baseUnit,
      }),
      recipe.cost,
    ],
    [tr('تكلفة الوحدة'), recipe.unitCost],
    [tr('سعر البيع قبل الضريبة'), recipe.item.salePrice],
  ];
  return (
    <section className="t-panel" aria-label={tr('ملخص التكلفة')}>
      <div className="t-panel-h">
        <h2>{tr('التكلفة التقديرية الحالية')}</h2>
      </div>
      <div className="t-panel-b">
        <dl className="t-facts">
          {facts.map(([label, value]) =>
            value === null ? null : (
              <div key={label}>
                <dt>{label}</dt>
                <dd className="t-num">{money(value, currency)}</dd>
              </div>
            ),
          )}
          {recipe.margin !== null ? (
            <div>
              <dt>{tr('هامش الربح')}</dt>
              <dd className="t-num">{formatAmount(recipe.margin, 2)}%</dd>
            </div>
          ) : null}
        </dl>
        {recipe.missingCost || recipe.cost === null ? (
          <Alert
            tone="warn"
            title={tr('تكلفة بعض المكونات غير معروفة بعد، فلا تُحسب تكلفة الدفعة.')}
          />
        ) : null}
      </div>
    </section>
  );
}

function ReadOnly({ recipe }: { recipe: Recipe }) {
  return (
    <section className="t-panel">
      {recipe.notes ? <div className="t-panel-b">{recipe.notes}</div> : null}
      <div className="t-tablewrap">
        <table className="t-table">
          <thead>
            <tr>
              <th>{tr('المادة')}</th>
              <th className="n">{tr('الكمية')}</th>
              <th>{tr('الوحدة')}</th>
              <th className="n">{tr('الهالك %')}</th>
            </tr>
          </thead>
          <tbody>
            {recipe.lines.map((l) => (
              <tr key={l.itemId}>
                <td>{l.nameAr}</td>
                <td className="n t-num">{qty(l.qty)}</td>
                <td>{l.unit ?? l.baseUnit}</td>
                <td className="n t-num">{qty(l.wastePct)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Form({
  recipe,
  choices,
  onSaved,
}: {
  recipe: Recipe | null;
  choices: Candidates;
  onSaved: () => void;
}) {
  const router = useRouter();
  const { may } = useMfgAccess();
  const costs = may('costs.view');
  const notesId = useId();
  const [itemId, setItemId] = useState(recipe?.item.id ?? '');
  const [outputQty, setOutputQty] = useState(recipe?.outputQty ?? '1');
  const [labour, setLabour] = useState(recipe?.labourCost ?? '');
  const [overhead, setOverhead] = useState(recipe?.overheadCost ?? '');
  const [notes, setNotes] = useState(recipe?.notes ?? '');
  const [active, setActive] = useState(recipe?.isActive ?? true);
  const [lines, setLines] = useState<Line[]>(() =>
    recipe
      ? recipe.lines.map((l, i) => ({
          key: i,
          itemId: l.itemId,
          qty: l.qty,
          unit: l.unit ?? '',
          wastePct: /[1-9]/.test(l.wastePct) ? l.wastePct : '',
        }))
      : [{ key: 0, itemId: '', qty: '', unit: '', wastePct: '' }],
  );
  const [steps, setSteps] = useState(recipe?.steps ?? []);
  const [byProducts, setByProducts] = useState(recipe?.byProducts ?? []);
  const [deleting, setDeleting] = useState(false);
  const { busy, failure, save } = useMfgSave();

  const product = choices.products.find((p) => p.id === itemId);
  const kind = recipe?.kind ?? (product ? (product.isStocked ? 'produce' : 'on_sale') : null);
  const unit = recipe?.item.baseUnit ?? product?.baseUnit;
  // A material already in the recipe stays listed even if it has since been switched off.
  const materials: Material[] = [
    ...choices.materials,
    ...(recipe?.lines ?? [])
      .filter((l) => !choices.materials.some((m) => m.id === l.itemId))
      .map((l) => ({
        id: l.itemId,
        sku: l.sku,
        nameAr: l.nameAr,
        baseUnit: l.baseUnit,
        tracking: l.tracking,
        units: l.unit ? [{ unit: l.unit, factor: l.factor }] : [],
      })),
  ];
  const picked = lines.filter((l) => l.itemId || l.qty);
  const duplicate = new Set(picked.map((l) => l.itemId)).size !== picked.length;
  const amountOk = (v: string) => !v || PRICE_RE.test(v);
  const problem = !itemId
    ? tr('اختر المنتج')
    : !picked.length
      ? tr('أضف مكونًا واحدًا على الأقل')
      : picked.some((l) => !l.itemId || !lineQtyOk(l.qty))
        ? tr('أكمل المادة والكمية في كل سطر')
        : duplicate
          ? tr('المادة مكررة في أكثر من سطر')
          : null;
  const valid =
    !problem &&
    isQty(outputQty) &&
    picked.every((l) => wasteOk(l.wastePct)) &&
    amountOk(labour) &&
    amountOk(overhead) &&
    // Without the right to see costs the by-products are left as they are.
    routingOk(steps, costs ? byProducts : []);

  const patch = (key: number, next: Partial<Line>) =>
    setLines((all) => all.map((l) => (l.key === key ? { ...l, ...next } : l)));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    const body = {
      outputQty,
      ...(kind === 'produce' && costs
        ? { labourCost: labour || '0', overheadCost: overhead || '0' }
        : {}),
      ...(kind === 'produce'
        ? {
            steps: steps.map((s) => ({ ...s, name: s.name.trim() })),
            ...(costs ? { byProducts } : {}),
          }
        : {}),
      notes: notes.trim() || null,
      lines: picked.map((l) => ({
        itemId: l.itemId,
        qty: l.qty,
        unit: l.unit || null,
        wastePct: l.wastePct || '0',
      })),
    };
    await save(async () => {
      if (recipe) {
        await api(`${MFG}/recipes/${recipe.id}`, {
          method: 'PUT',
          body: { ...body, isActive: active },
        });
        onSaved();
      } else {
        const made = await api<{ id: string }>(`${MFG}/recipes`, {
          method: 'POST',
          body: { itemId, ...body },
        });
        router.push(`/manufacturing/recipes/${made.id}`);
      }
    });
  }

  return (
    <form onSubmit={submit} style={{ display: 'grid', gap: 16 }}>
      <section className="t-panel">
        <div className="t-panel-b" style={{ display: 'grid', gap: 12 }}>
          <div style={grid}>
            {recipe ? (
              <Field label={tr('المنتج')} value={recipe.item.nameAr} readOnly />
            ) : (
              <SelectField
                label={tr('المنتج')}
                value={itemId}
                onChange={(e) => setItemId(e.target.value)}
              >
                <option value="">{tr('اختر صنفًا ليست له قائمة مكونات')}</option>
                {choices.products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.sku} {p.nameAr}
                    {p.isStocked ? '' : tr(' (غير مخزني)')}
                  </option>
                ))}
              </SelectField>
            )}
            <Field
              label={tr('الكمية التي تنتجها قائمة المكونات{value}', {
                value: unit ? ` (${unit})` : '',
              })}
              inputMode="decimal"
              dir="ltr"
              value={outputQty}
              error={isQty(outputQty) ? null : tr('كمية غير صحيحة')}
              onChange={(e) => setOutputQty(latin(e.target.value))}
            />
            {kind === 'produce' && costs ? (
              <>
                <Field
                  label={tr('أجور التصنيع للدفعة')}
                  inputMode="decimal"
                  dir="ltr"
                  value={labour}
                  error={amountOk(labour) ? null : tr('مبلغ غير صحيح')}
                  onChange={(e) => setLabour(latin(e.target.value))}
                />
                <Field
                  label={tr('مصاريف أخرى للدفعة')}
                  inputMode="decimal"
                  dir="ltr"
                  value={overhead}
                  error={amountOk(overhead) ? null : tr('مبلغ غير صحيح')}
                  onChange={(e) => setOverhead(latin(e.target.value))}
                />
              </>
            ) : null}
          </div>
          {kind === 'on_sale' ? (
            <Alert
              tone="info"
              title={tr(
                'هذا الصنف غير مخزني: عند ترحيل فاتورة بيعه (ومنها الكاشير) تُخصم مكوناته من مستودع الفاتورة تلقائيًا.',
              )}
            />
          ) : null}
        </div>
      </section>

      <section className="t-panel" aria-label={tr('المكونات')}>
        <div className="t-panel-h">
          <h2>{tr('المكونات')}</h2>
        </div>
        <div className="t-panel-b" style={{ display: 'grid', gap: 12 }}>
          {lines.map((l, i) => {
            const n = i + 1;
            const material = materials.find((m) => m.id === l.itemId);
            const usable = materials.filter(
              (m) => m.id !== itemId && (kind !== 'on_sale' || m.tracking === 'none'),
            );
            return (
              <div key={l.key} className="t-row" role="group" aria-label={tr('المكون {n}', { n })}>
                <select
                  className="t-select"
                  style={{ flex: '3 1 200px', width: 'auto' }}
                  aria-label={tr('المادة {n}', { n })}
                  value={l.itemId}
                  onChange={(e) => patch(l.key, { itemId: e.target.value, unit: '' })}
                >
                  <option value="">{tr('اختر مادة')}</option>
                  {material && !usable.includes(material) ? (
                    <option value={material.id}>{material.nameAr}</option>
                  ) : null}
                  {usable.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.sku} {m.nameAr}
                    </option>
                  ))}
                </select>
                <input
                  className="t-input t-num"
                  style={{ flex: '1 1 90px', width: 'auto' }}
                  inputMode="decimal"
                  dir="ltr"
                  placeholder={tr('الكمية')}
                  aria-label={tr('الكمية {n}', { n })}
                  aria-invalid={l.qty && !lineQtyOk(l.qty) ? true : undefined}
                  value={l.qty}
                  onChange={(e) => patch(l.key, { qty: latin(e.target.value) })}
                />
                <select
                  className="t-select"
                  style={{ flex: '1 1 110px', width: 'auto' }}
                  aria-label={tr('الوحدة {n}', { n })}
                  value={l.unit}
                  disabled={!material}
                  onChange={(e) => patch(l.key, { unit: e.target.value })}
                >
                  <option value="">{material?.baseUnit ?? tr('الوحدة')}</option>
                  {material?.units.map((u) => (
                    <option key={u.unit} value={u.unit}>
                      {u.unit}
                    </option>
                  ))}
                </select>
                <input
                  className="t-input t-num"
                  style={{ flex: '1 1 90px', width: 'auto' }}
                  inputMode="decimal"
                  dir="ltr"
                  placeholder={tr('الهالك %')}
                  aria-label={tr('نسبة الهالك {n}', { n })}
                  aria-invalid={wasteOk(l.wastePct) ? undefined : true}
                  value={l.wastePct}
                  onChange={(e) => patch(l.key, { wastePct: latin(e.target.value) })}
                />
                <button
                  type="button"
                  className="t-btn t-btn-ghost t-btn-sm"
                  aria-label={tr('حذف المكون {n}', { n })}
                  disabled={lines.length === 1}
                  onClick={() => setLines((all) => all.filter((x) => x.key !== l.key))}
                >
                  {tr('حذف')}
                </button>
              </div>
            );
          })}
          <button
            type="button"
            className="t-btn t-btn-secondary"
            style={{ justifySelf: 'start' }}
            disabled={lines.length >= 200}
            onClick={() =>
              setLines((all) => [
                ...all,
                {
                  key: Math.max(...all.map((l) => l.key)) + 1,
                  itemId: '',
                  qty: '',
                  unit: '',
                  wastePct: '',
                },
              ])
            }
          >
            {tr('إضافة مكون')}
          </button>
        </div>
      </section>

      {kind === 'produce' ? (
        <RoutingFields
          materials={choices.materials.filter((m) => m.id !== itemId)}
          steps={steps}
          setSteps={setSteps}
          byProducts={costs ? byProducts : []}
          setByProducts={setByProducts}
        />
      ) : null}

      <section className="t-panel">
        <div className="t-panel-b" style={{ display: 'grid', gap: 12 }}>
          <div className="t-field">
            <label className="t-label" htmlFor={notesId}>
              {tr('ملاحظات')}
            </label>
            <textarea
              id={notesId}
              className="t-textarea"
              maxLength={1000}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>
          {recipe ? (
            <label className="t-check">
              <input
                type="checkbox"
                checked={active}
                onChange={(e) => setActive(e.target.checked)}
              />
              {tr('قائمة المكونات فعّالة')}
            </label>
          ) : null}
          <FailureAlert failure={failure} />
          {problem ? <p className="t-muted">{problem}</p> : null}
        </div>
        <div className="t-panel-f">
          <SubmitButton busy={busy || !valid} className="t-btn t-btn-primary">
            {tr('حفظ قائمة المكونات')}
          </SubmitButton>
          {recipe ? (
            <button
              type="button"
              className="t-btn t-btn-danger-quiet t-push"
              onClick={() => setDeleting(true)}
            >
              {tr('حذف قائمة المكونات')}
            </button>
          ) : null}
        </div>
      </section>
      {deleting && recipe ? (
        <ConfirmDialog
          title={tr('حذف قائمة المكونات')}
          confirm={tr('نعم، احذفها')}
          danger
          busy={busy}
          onClose={() => setDeleting(false)}
          onConfirm={() =>
            void save(async () => {
              await api(`${MFG}/recipes/${recipe.id}`, { method: 'DELETE' });
              router.push('/manufacturing/recipes');
            }).then((ok) => ok || setDeleting(false))
          }
        >
          {tr('تُحذف قائمة المكونات. تبقى أوامر الإنتاج السابقة بموادها الخام.')}
        </ConfirmDialog>
      ) : null}
    </form>
  );
}
