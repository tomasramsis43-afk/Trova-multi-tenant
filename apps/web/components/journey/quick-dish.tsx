'use client';

import { useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { canCompany } from '../../lib/nav';
import { parseAmount } from '../../lib/pos/amount';
import { useSession } from '../../lib/session';
import { latin } from '../inventory/common';
import { R, type Menu, type Named } from '../restaurant/data';
import { Messages, useAction } from '../sales/common';
import { Field } from '../ui';
import { saleTax, type TaxCode } from './quick-item';
import {
  createItem,
  findItem,
  qtyOk,
  RecipeLines,
  UNITS,
  type ItemRow,
  type Line,
} from './quick-product';
import { tr } from '../../lib/i18n';

const blank = (): Line[] => [{ key: 0, name: '', qty: '', unit: UNITS[0]! }];

/** What the server answers when the thing is already there: a second try of the same dish. */
const already = (code: string, seen: () => void) => (err: unknown) => {
  if (!(err instanceof ApiError) || err.code !== code) throw err;
  seen();
};

const OLD_SECTION = 'المنيو'; // i18n-ignore terminology-ignore: saved data

/** The section to put a dish in, and the station that cooks it; made the first time. */
async function place(branchId: string, section: string, kitchen: boolean) {
  const menu = await api<Menu>(`${R}/menu?branchId=${branchId}`);
  const name = section.trim() || tr('قائمة الطعام');
  const sectionId =
    menu.sections.find((s) => s.name === name)?.id ??
    // What the first section was called before; restaurants still have it.
    (section.trim() ? undefined : menu.sections.find((s) => s.name === OLD_SECTION)?.id) ??
    (await api<{ id: string }>(`${R}/sections`, { method: 'POST', body: { name } })).id;
  if (!kitchen) return { sectionId, stationId: null };
  const stations = await api<Named[]>(`${R}/stations`);
  const stationId =
    (stations.find((s) => s.name === tr('المطبخ')) ?? stations[0])?.id ??
    (await api<{ id: string }>(`${R}/stations`, { method: 'POST', body: { name: tr('المطبخ') } }))
      .id;
  return { sectionId, stationId };
}

/**
 * Dishes one after the other: a name and a price, and if the company keeps recipes, what one
 * plate takes, so that the sale takes it out of stock and shows what it earned.
 */
export function QuickDish({ registered, onClose }: { registered: boolean; onClose: () => void }) {
  const { access } = useSession();
  const recipes =
    access.modules.includes('manufacturing') && canCompany(access, 'manufacturing.recipes.manage');
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [section, setSection] = useState('');
  const [kitchen, setKitchen] = useState(true);
  const [lines, setLines] = useState<Line[]>(blank);
  const [added, setAdded] = useState(0);
  const [clash, setClash] = useState<string | null>(null);
  const [kept, setKept] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  const value = price.trim() ? parseAmount(latin(price)) : null;
  const used = lines.filter((l) => l.name.trim() || l.qty);
  const names = used.map((l) => l.name.trim());
  const problem = !name.trim()
    ? tr('اكتب اسم الصنف')
    : value === null
      ? tr('اكتب سعر البيع')
      : used.some((l) => !l.name.trim() || !qtyOk(l.qty) || !l.unit.trim())
        ? tr('اكتب اسم كل مادة خام وكميتها ووحدتها')
        : new Set(names).size !== names.length || names.includes(name.trim())
          ? tr('المادة الخام مكررة أو تحمل اسم المنتج نفسه')
          : null;

  function save() {
    if (problem || busy) return;
    void run(async () => {
      const taxId = saleTax(await api<TaxCode[]>('/v1/sales/tax-codes'), registered);
      if (!taxId) throw new ApiError(400, 'TAX_CODE_NOT_FOUND', {});
      // Looked up before anything is made: a material already there keeps its own unit.
      setClash(null);
      setKept(null);
      // Something bought and sold as it is (a bottle) goes on the menu itself, with no recipe.
      const bottle = await findItem(name.trim());
      if (bottle && used.length) {
        setClash(tr('«{name}» صنف له رصيد في المستودع: يُضاف بدون مكونات.', { name: name.trim() }));
        return;
      }
      const found: (ItemRow | null)[] = [];
      for (const l of used) found.push(await findItem(l.name.trim()));
      const other = used.findIndex((l, i) => found[i] && found[i]!.baseUnit !== l.unit.trim());
      if (other >= 0) {
        setClash(
          tr('«{name}» مسجلة بوحدة «{unit}». اكتب الكمية بالوحدة نفسها.', {
            name: used[other]!.name.trim(),
            unit: found[other]!.baseUnit,
          }),
        );
        return;
      }
      const [branch] = await api<{ id: string }[]>(`${R}/branches`);
      if (!branch) throw new ApiError(404, 'BRANCH_NOT_FOUND', {});
      const where = await place(branch.id, section, kitchen);
      // What is typed is what the guest pays, as in a shop: the tax is inside it.
      const priced = { salePriceGross: value!, saleTaxCodeId: taxId };
      // A dish is not kept in stock: what it is made of is.
      const existing = bottle ?? (await findItem(name.trim(), false));
      if (existing) {
        await api(`/v1/inventory/items/${existing.id}`, { method: 'PATCH', body: priced });
      }
      const dish =
        existing?.id ??
        (await createItem('D', name.trim(), tr('قطعة'), { isStocked: false, ...priced }))!.id;
      let there = false;
      const seen = () => {
        there = true;
      };
      if (used.length) {
        const recipeLines: { itemId: string; qty: string }[] = [];
        for (const [i, l] of used.entries()) {
          const id =
            found[i]?.id ??
            (await createItem('M', l.name.trim(), l.unit.trim(), { saleTaxCodeId: taxId }))!.id;
          recipeLines.push({ itemId: id, qty: l.qty });
        }
        await api('/v1/manufacturing/recipes', {
          method: 'POST',
          body: { itemId: dish, outputQty: '1', lines: recipeLines },
        }).catch(already('RECIPE_EXISTS', seen));
      }
      await api(`${R}/menu-items`, {
        method: 'POST',
        body: {
          itemId: dish,
          sectionId: where.sectionId,
          ...(where.stationId ? { stationId: where.stationId } : {}),
          groupIds: [],
        },
      }).catch(already('ITEM_ON_MENU', seen));
      if (there) {
        setKept(
          tr(
            '«{name}» كان مسجلًا، فحدّثنا سعره. يُعدَّل قسمه من قائمة الطعام ومكوناته من قوائم المكونات.',
            {
              name: name.trim(),
            },
          ),
        );
      }
      setName('');
      setPrice('');
      setLines(blank());
      setAdded((n) => n + 1);
    });
  }

  return (
    <form
      className="t-stack"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <Messages
        error={clash ?? error}
        notice={kept ?? (added ? tr('أضفنا {n}', { n: added }) : null)}
      />
      <Field
        label={tr('اسم الطبق أو المشروب')}
        maxLength={200}
        readOnly={busy}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Field
        label={tr('سعر البيع (ما يدفعه العميل)')}
        hint={registered ? tr('السعر شامل الضريبة، ويحسبها البرنامج تلقائيًا.') : undefined}
        inputMode="decimal"
        readOnly={busy}
        value={price}
        onChange={(e) => setPrice(e.target.value)}
      />
      <Field
        label={tr('القسم في قائمة الطعام (اختياري)')}
        maxLength={60}
        readOnly={busy}
        value={section}
        onChange={(e) => setSection(e.target.value)}
      />
      <label className="t-check">
        <input type="checkbox" checked={kitchen} onChange={(e) => setKitchen(e.target.checked)} />
        {tr('يُرسل إلى المطبخ عند الطلب')}
      </label>
      {recipes ? (
        <details className="t-disclosure">
          <summary>{tr('مكوناته، لحساب ربحه (اختياري)')}</summary>
          <div className="t-stack">
            <p className="t-hint">{tr('المواد الخام للوحدة الواحدة المباعة')}</p>
            <RecipeLines lines={lines} busy={busy} onChange={setLines} />
          </div>
        </details>
      ) : null}
      {problem && (name || price || used.length) ? <p className="t-muted">{problem}</p> : null}
      <div className="t-row">
        <button type="submit" className="t-btn t-btn-primary" disabled={busy || Boolean(problem)}>
          {tr('أضف إلى قائمة الطعام')}
        </button>
        <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
          {tr('تم')}
        </button>
      </div>
    </form>
  );
}
