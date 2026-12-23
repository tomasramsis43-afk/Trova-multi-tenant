// What the start and finish dialogs hold, apart from how it is drawn.
import { add, compare, sub } from '@trova/money';
import { isQty } from '../inventory/common';
import { total, type OrderDetail, type OrderMaterial, type Tracking } from './data';
import { tr } from '../../lib/i18n';

export interface Pick {
  lotCode: string;
  qty: string;
}
export interface Row {
  itemId: string;
  name: string;
  unit: string;
  tracking: Tracking;
  /** Known lots with what can be taken of each. None for a material added by hand. */
  lots: { code: string; qty: string; expiryDate: string | null }[];
  picks: Pick[];
}

/** Takes `need` from the lots in the order given (first to expire first). */
export function fillLots(need: string, lots: Row['lots'], tracking: Tracking): Pick[] {
  const picks: Pick[] = [];
  let left = need;
  for (const lot of lots) {
    if (compare(left, '0') <= 0) break;
    const most = tracking === 'serial' ? '1' : lot.qty;
    if (compare(most, '0') <= 0) continue;
    const take = compare(left, most) < 0 ? left : most;
    picks.push({ lotCode: lot.code, qty: take });
    left = sub(left, take);
  }
  // What the lots do not cover stays visible, waiting for a lot.
  if (compare(left, '0') > 0 || !picks.length) picks.push({ lotCode: '', qty: left });
  return picks;
}

function rowOf(m: OrderMaterial, issued: boolean): Row {
  const consumed = issued ? m.consumed : [];
  // What was already issued is out of the stock, yet still this order's to keep.
  const lots = (m.lots ?? []).map((l) => ({ ...l }));
  for (const c of consumed) {
    if (!c.lotCode) continue;
    const lot = lots.find((l) => l.code === c.lotCode);
    if (lot) lot.qty = add(lot.qty, c.qty);
    else lots.push({ code: c.lotCode, qty: c.qty, expiryDate: null });
  }
  let picks: Pick[];
  if (issued) {
    picks = consumed.map((c) => ({ lotCode: c.lotCode ?? '', qty: c.qty }));
    if (!picks.length) picks = [{ lotCode: '', qty: '0' }];
  } else {
    picks =
      m.tracking === 'none'
        ? [{ lotCode: '', qty: m.plannedQty }]
        : fillLots(m.plannedQty, lots, m.tracking);
  }
  return { itemId: m.itemId, name: m.nameAr, unit: m.baseUnit, tracking: m.tracking, lots, picks };
}

export function rowsOf(order: OrderDetail): Row[] {
  const issued = order.status === 'in_progress';
  return order.materials.map((m) => rowOf(m, issued));
}

const empty = (v: string) => v === '' || /^0+(\.0*)?$/.test(v);

/** The materials to send, or the first thing wrong with them. */
export function materialsOf(rows: Row[]) {
  const materials: { itemId: string; qty: string; lotCode?: string }[] = [];
  const seen = new Set<string>();
  let problem: string | null = null;
  for (const r of rows) {
    for (const p of r.picks) {
      if (empty(p.qty)) continue;
      const lot = r.tracking === 'none' ? '' : p.lotCode.trim();
      const key = `${r.itemId}:${lot}`;
      if (!isQty(p.qty)) problem ??= tr('كمية غير صحيحة: {name}', { name: r.name });
      else if (r.tracking !== 'none' && !lot)
        problem ??= tr('اختر التشغيلة: {name}', { name: r.name });
      else if (r.tracking === 'serial' && compare(p.qty, '1') !== 0) {
        problem ??= tr('كمية الرقم التسلسلي 1: {name}', { name: r.name });
      } else if (seen.has(key)) problem ??= tr('التشغيلة مكررة: {name}', { name: r.name });
      seen.add(key);
      materials.push({ itemId: r.itemId, qty: p.qty, ...(lot ? { lotCode: lot } : {}) });
    }
  }
  return { materials, problem };
}

export interface Output {
  qty: string;
  lotCode: string;
  expiryDate: string;
}

export const serialsOf = (text: string) =>
  text
    .split(/[\n,،]+/)
    .map((s) => s.trim())
    .filter(Boolean);

/** The outputs to send, how much they make, and the first thing wrong with them. */
export function outputsOf(tracking: Tracking, rows: Output[], serials: string, expiry: string) {
  if (tracking === 'serial') {
    const codes = serialsOf(serials);
    const problem = !codes.length
      ? tr('أدخل الأرقام التسلسلية للمنتج')
      : codes.some((c) => c.length > 60)
        ? tr('الرقم التسلسلي أطول من 60 حرفًا')
        : codes.length > 500
          ? tr('الحد الأقصى 500 رقم تسلسلي في الأمر')
          : new Set(codes).size !== codes.length
            ? tr('يوجد رقم تسلسلي مكرر')
            : null;
    const outputs = codes.map((lotCode) => ({
      qty: '1',
      lotCode,
      ...(expiry ? { expiryDate: expiry } : {}),
    }));
    return { outputs, produced: String(codes.length), problem };
  }
  let problem: string | null = null;
  for (const r of rows) {
    if (!isQty(r.qty)) problem ??= tr('أدخل الكمية المنتجة');
    else if (tracking === 'batch' && !r.lotCode.trim()) problem ??= tr('أدخل رقم تشغيلة المنتج');
  }
  const outputs = rows.map((r) => ({
    qty: r.qty,
    ...(tracking === 'batch' ? { lotCode: r.lotCode.trim() } : {}),
    ...(tracking === 'batch' && r.expiryDate ? { expiryDate: r.expiryDate } : {}),
  }));
  return { outputs, produced: total(rows.map((r) => (isQty(r.qty) ? r.qty : '0'))), problem };
}
