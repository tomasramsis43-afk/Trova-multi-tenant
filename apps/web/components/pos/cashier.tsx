'use client';

import { add, compare, mul, roundToCurrency, sub } from '@trova/money';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { currencyLabel, formatAmount, formatDateTime } from '../../lib/format';
import { ApiError } from '../../lib/api';
import { messageFor } from '../../lib/errors';
import {
  filterCatalog,
  findByCode,
  toCartLines,
  type CartItem,
  type CatalogItem,
} from '../../lib/pos/cart';
import { checkout, rangeStatus } from '../../lib/pos/checkout';
import { MAX_DISCOUNT, MAX_LINES, type PosConfig, type ReceiptData } from '../../lib/pos/config';
import { DEFAULT_PRINT, printReceipt, type PrintSettings } from '../../lib/pos/print';
import { discountLines, priceSale, SaleError } from '../../lib/pos/sale';
import { closeShift, type Call, type ShiftResult } from '../../lib/pos/shift';
import type { DeviceRecord, PosStore, StoredSale } from '../../lib/pos/store';
import { reserveBlock, syncPending, type Post } from '../../lib/pos/sync';
import { Dialog, SelectField } from '../ui';
import { ThemeToggle } from '../../app/theme-toggle';
import { Receipt } from './receipt';
import { ReturnDialog } from './return-dialog';

const SYNC_EVERY_MS = 60_000;
/** Receipts offered for printing again. */
const RECENT = 30;

interface Held {
  at: string;
  cart: CartItem[];
  discount: string;
}

type Open =
  | { kind: 'pay' }
  /** `fresh` when just saved, rather than opened again from the list. */
  | { kind: 'receipt'; number: string; data: ReceiptData; fresh: boolean }
  | { kind: 'receipts' }
  | { kind: 'print' }
  | { kind: 'held' }
  | { kind: 'return' }
  | { kind: 'close' }
  | { kind: 'closed'; result: ShiftResult };

/** A typed amount such as "1,250.5" as a plain decimal string, or null when it is not one. */
export function parseAmount(text: string): string | null {
  const clean = text.replace(/[,\s]/g, '');
  return /^\d{1,12}(\.\d{1,2})?$/.test(clean) ? clean : null;
}

const validPercent = (text: string) =>
  text === '' || (/^\d{1,2}(\.\d{1,2})?$/.test(text) && compare(text, String(MAX_DISCOUNT)) <= 0);

export function Cashier({
  store,
  call,
  catalog,
  config,
  returns = false,
  onShiftClosed,
  onLock,
}: {
  store: PosStore;
  call: Call;
  catalog: CatalogItem[];
  config: PosConfig;
  /** The server is known to take returns. */
  returns?: boolean;
  onShiftClosed: () => void;
  onLock: () => void;
}) {
  const [cart, setCart] = useState<CartItem[]>([]);
  const [query, setQuery] = useState('');
  const [discount, setDiscount] = useState('');
  const [tender, setTender] = useState('');
  const [counted, setCounted] = useState('');
  const [held, setHeld] = useState<Held[]>([]);
  const [open, setOpen] = useState<Open | null>(null);
  const [printing, setPrinting] = useState<PrintSettings>(DEFAULT_PRINT);
  const receiptRef = useRef<HTMLDivElement>(null);
  const [online, setOnline] = useState(true);
  const [sales, setSales] = useState<StoredSale[]>([]);
  const [device, setDevice] = useState<DeviceRecord | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const syncing = useRef(false);
  const paying = useRef(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    setSales(await store.listSales());
    setDevice(await store.loadDevice());
  }, [store]);

  const sync = useCallback(async () => {
    if (syncing.current) return;
    syncing.current = true;
    try {
      const d = await store.loadDevice();
      if (!d) return;
      const out = await syncPending(store, call as Post, d.deviceId);
      setOnline(out.stopped !== 'network');
      if (out.stopped === 'error') {
        setMessage(messageFor(new ApiError(400, out.errorCode ?? 'REQUEST_FAILED')));
      }
      // Top the numbers up while the network is there, before the block runs out.
      if (out.stopped === null && rangeStatus((await store.loadDevice())!).low) {
        await reserveBlock(store, call as Post);
      }
    } catch (err) {
      setMessage(messageFor(err));
    } finally {
      syncing.current = false;
      await refresh();
    }
  }, [store, call, refresh]);

  useEffect(() => {
    void refresh();
    void store.getMeta<Held[]>('held').then((h) => h && setHeld(h));
    void store.getMeta<PrintSettings>('print').then((p) => p && setPrinting(p));
    void sync();
    const id = window.setInterval(() => void sync(), SYNC_EVERY_MS);
    const up = () => void sync();
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, [store, sync, refresh]);

  const discountOk = validPercent(discount);
  const priced = useMemo(() => {
    if (cart.length === 0) return null;
    const lines = discountOk
      ? discountLines(toCartLines(cart), discount || '0', config.currency)
      : toCartLines(cart);
    // A cart worth nothing (a free item alone) cannot be sold; it must not take the screen down.
    try {
      return priceSale(lines, config.currency);
    } catch (err) {
      if (err instanceof SaleError && err.code === 'ZERO_VALUE') return null;
      throw err;
    }
  }, [cart, discount, discountOk, config.currency]);
  const total = priced?.total ?? '0';
  const pieces = cart.reduce((a, l) => a + l.qty, 0);
  const pending = sales.filter((s) => s.status === 'pending').length;
  const problems = sales.filter((s) => s.status === 'failed' || s.status === 'rejected').length;
  const range = device ? rangeStatus(device) : null;
  const shiftSales = sales.filter(
    (s) => (JSON.parse(s.payload) as { shiftId: string }).shiftId === device?.shiftId,
  );
  const refused = sales.some((s) => s.status === 'rejected');
  const worthless = cart.length > 0 && priced === null;
  const canSign = !range?.exhausted && !refused;
  const canPay = priced !== null && discountOk && canSign;

  function setQty(id: string, qty: number) {
    setCart((c) =>
      c
        .map((l) => (l.item.id === id ? { ...l, qty: Math.max(0, Math.min(999, qty)) } : l))
        .filter((l) => l.qty > 0),
    );
  }
  function addItem(item: CatalogItem) {
    setMessage('');
    // The server takes at most this many lines in one sale.
    if (cart.length >= MAX_LINES && !cart.some((l) => l.item.id === item.id)) {
      return setMessage(`الحد الأقصى ${MAX_LINES} صنف في الفاتورة الواحدة.`);
    }
    setCart((c) =>
      c.some((l) => l.item.id === item.id)
        ? c.map((l) => (l.item.id === item.id ? { ...l, qty: Math.min(999, l.qty + 1) } : l))
        : [...c, { item, qty: 1 }],
    );
  }
  function onSearchEnter() {
    const list = filterCatalog(catalog, query);
    const item = findByCode(catalog, query) ?? (list.length === 1 ? list[0]! : null);
    if (!item) return setMessage('لا يوجد صنف بهذا الاسم أو الباركود.');
    addItem(item);
    setQuery('');
  }
  function reset() {
    setCart([]);
    setDiscount('');
    setTender('');
  }
  async function saveHeld(next: Held[]) {
    setHeld(next);
    await store.setMeta('held', next);
  }
  async function hold() {
    await saveHeld([...held, { at: new Date().toISOString(), cart, discount }]);
    reset();
  }
  function resume(i: number) {
    const sale = held[i]!;
    // The sale on screen takes the resumed one's place, so nothing is lost.
    const next =
      cart.length > 0
        ? held.map((h, j) => (j === i ? { ...h, cart, discount } : h))
        : held.filter((_, j) => j !== i);
    setCart(sale.cart);
    setDiscount(sale.discount);
    setOpen(null);
    void saveHeld(next);
  }

  const tendered = parseAmount(tender);
  const enough = tendered !== null && priced !== null && compare(tendered, total) >= 0;

  function notSaved(err: unknown, what: string) {
    setMessage(
      err instanceof Error && err.message === 'NUMBER_RANGE_EXHAUSTED'
        ? 'نفدت أرقام الفواتير المحجوزة. اتصل بالإنترنت لحجز أرقام جديدة.'
        : `تعذّر حفظ ${what} على الجهاز. لم يُسجل شيء.`,
    );
    setOpen(null);
  }

  async function confirmPay() {
    // A second Enter must not take the same money twice.
    if (!enough || !priced || paying.current) return;
    paying.current = true;
    setBusy(true);
    try {
      const data: ReceiptData = {
        at: new Date().toISOString(),
        lines: cart.map((l, i) => ({
          name: l.item.nameAr,
          qty: l.qty,
          unitPrice: l.item.unitPrice,
          net: priced.lines[i]!.net,
          tax: priced.lines[i]!.tax,
        })),
        discountPercent: discount || '0',
        net: priced.net,
        tax: priced.tax,
        total: priced.total,
        tendered: tendered!,
        change: sub(tendered!, priced.total),
        companyName: config.companyName,
        vatNumber: config.vatNumber,
      };
      const lines = discountLines(toCartLines(cart), discount || '0', config.currency);
      const { sale } = await checkout(store, {
        lines,
        currency: config.currency,
        receipt: data,
      });
      reset();
      setOpen({ kind: 'receipt', number: `${config.deviceCode}-${sale.seq}`, data, fresh: true });
      // On screen at once: with a poor network the sync can take long.
      void refresh();
      void sync();
    } catch (err) {
      notSaved(err, 'البيع');
    } finally {
      paying.current = false;
      setBusy(false);
    }
  }

  async function confirmClose() {
    const cash = parseAmount(counted);
    if (cash === null) return;
    setBusy(true);
    try {
      const result = await closeShift(store, call, roundToCurrency(cash, config.currency));
      setOpen({ kind: 'closed', result });
    } catch (err) {
      setMessage(
        err instanceof Error && err.message === 'UNSYNCED_SALES'
          ? 'توجد مبيعات لم تصل إلى الخادم. اتصل بالإنترنت ثم أعد الإغلاق.'
          : messageFor(err),
      );
      setOpen(null);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'F2') {
        e.preventDefault();
        setOpen(null);
        searchRef.current?.focus();
      }
      if (e.key === 'F9' && canPay && !open) {
        e.preventDefault();
        setTender('');
        setOpen({ kind: 'pay' });
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canPay, open]);

  const print = useCallback(() => {
    if (receiptRef.current) printReceipt(receiptRef.current.firstElementChild!, printing.paper);
  }, [printing.paper]);
  const autoPrinted = useRef('');
  useEffect(() => {
    if (open?.kind !== 'receipt' || !open.fresh || !printing.auto) return;
    // Once for each receipt, whatever else makes this run again.
    if (autoPrinted.current === open.number) return;
    autoPrinted.current = open.number;
    print();
  }, [open, printing.auto, print]);
  function savePrinting(next: PrintSettings) {
    setPrinting(next);
    void store.setMeta('print', next);
  }

  const closeDialog = useCallback(() => setOpen(null), []);
  const money = (v: string) => formatAmount(v);
  const list = filterCatalog(catalog, query);
  const [sold, returned] = [
    shiftSales.filter((s) => s.kind !== 'return'),
    shiftSales.filter((s) => s.kind === 'return'),
  ];
  const sumOf = (docs: StoredSale[]) => add('0', ...docs.map((s) => s.total));
  const quick = priced
    ? [
        ...new Set(
          [total, ...[50, 100, 200].map((n) => String(Math.ceil(Number(total) / n) * n))].filter(
            (v) => compare(v, total) >= 0,
          ),
        ),
      ]
    : [];

  return (
    <div className="pos">
      <header className="pos-top">
        <div className="pos-who">
          <b>{config.deviceName}</b>
          <span>{config.companyName}</span>
        </div>
        <span className="pos-spacer" />
        <span className={`t-badge ${online ? 'is-ok' : 'is-warn'}`} role="status">
          {online ? 'متصل' : 'بدون إنترنت'}
        </span>
        <span className={`t-badge ${pending ? 'is-warn' : ''}`}>بانتظار المزامنة {pending}</span>
        {problems ? <span className="t-badge is-bad">عمليات تحتاج مراجعة {problems}</span> : null}
        {range?.low ? <span className="t-badge is-warn">متبقي {range.left} رقم فاتورة</span> : null}
        <ThemeToggle />
        <button
          type="button"
          className="t-btn t-btn-secondary t-btn-sm"
          onClick={() => setOpen({ kind: 'receipts' })}
        >
          الإيصالات
        </button>
        <button type="button" className="t-btn t-btn-secondary t-btn-sm" onClick={onLock}>
          قفل الشاشة
        </button>
        <button
          type="button"
          className="t-btn t-btn-secondary t-btn-sm"
          onClick={() => {
            setCounted('');
            setOpen({ kind: 'close' });
          }}
        >
          إغلاق الوردية
        </button>
      </header>

      {refused ? (
        <p className="pos-message" role="alert">
          رفض الخادم عملية بيع، فتوقف البيع على هذا الجهاز. المبيعات محفوظة عليه: لا تمسح بيانات
          المتصفح، وتواصل مع مدير الشركة.
        </p>
      ) : null}
      {worthless ? (
        <p className="pos-message" role="alert">
          قيمة الفاتورة صفر، ولا يمكن إتمام بيعها. أضف صنفًا له سعر.
        </p>
      ) : null}
      {message ? (
        <p className="pos-message" role="alert">
          {message}
        </p>
      ) : null}

      <div className="pos-main">
        <section className="pos-panel" aria-label="الأصناف">
          <div className="pos-finder">
            <input
              ref={searchRef}
              type="search"
              className="t-input"
              autoFocus
              autoComplete="off"
              aria-label="الباركود أو اسم الصنف"
              placeholder="الباركود أو اسم الصنف (F2)"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  onSearchEnter();
                }
              }}
            />
          </div>
          {list.length ? (
            <div className="pos-items">
              {list.map((i) => (
                <button type="button" className="pos-item" key={i.id} onClick={() => addItem(i)}>
                  <b>{i.nameAr}</b>
                  <small className="t-num">{i.barcode ?? i.sku}</small>
                  <span className="pos-price t-num">{money(i.unitPrice)}</span>
                </button>
              ))}
            </div>
          ) : (
            <p className="pos-empty">
              {catalog.length
                ? 'لا يوجد صنف بهذا الاسم أو الباركود'
                : 'لا توجد أصناف للبيع. أضف سعر بيع ورمز ضريبة للأصناف ثم أعد فتح الشاشة.'}
            </p>
          )}
        </section>

        <aside className="pos-panel pos-sale" aria-label="البيع الحالي">
          <div className="pos-sale-head">
            <b>بيع جديد</b>
            <span className="t-badge">{pieces} قطعة</span>
            <span className="pos-spacer" />
            {returns ? (
              <button
                type="button"
                className="t-btn t-btn-secondary t-btn-sm"
                disabled={!canSign}
                onClick={() => setOpen({ kind: 'return' })}
              >
                مرتجع
              </button>
            ) : null}
            <button
              type="button"
              className="t-btn t-btn-secondary t-btn-sm"
              onClick={() => setOpen({ kind: 'held' })}
            >
              المعلّقة{held.length ? ` (${held.length})` : ''}
            </button>
          </div>
          <div className="pos-lines">
            {cart.length ? (
              cart.map(({ item, qty }) => (
                <div className="pos-line" key={item.id}>
                  <div>
                    <b>{item.nameAr}</b>
                    <div className="pos-muted t-num">
                      {money(item.unitPrice)} × {qty}
                    </div>
                  </div>
                  <b className="t-num">{money(mul(item.unitPrice, String(qty)))}</b>
                  <div className="pos-qty">
                    <button
                      type="button"
                      aria-label={`إنقاص ${item.nameAr}`}
                      onClick={() => setQty(item.id, qty - 1)}
                    >
                      −
                    </button>
                    <input
                      className="t-num"
                      inputMode="numeric"
                      aria-label={`كمية ${item.nameAr}`}
                      value={qty}
                      onChange={(e) =>
                        setQty(item.id, Number(e.target.value.replace(/\D/g, '')) || 0)
                      }
                    />
                    <button
                      type="button"
                      aria-label={`زيادة ${item.nameAr}`}
                      onClick={() => setQty(item.id, qty + 1)}
                    >
                      +
                    </button>
                  </div>
                  <button type="button" className="pos-remove" onClick={() => setQty(item.id, 0)}>
                    حذف
                  </button>
                </div>
              ))
            ) : (
              <p className="pos-empty">السلة فارغة. امسح الباركود أو اختر صنفًا</p>
            )}
          </div>
          <div className="pos-totals">
            <label className="pos-row">
              <span>خصم %</span>
              <input
                className="t-input t-num pos-disc"
                inputMode="decimal"
                aria-label="نسبة الخصم"
                aria-invalid={discountOk ? undefined : true}
                value={discount}
                placeholder="0"
                onChange={(e) => setDiscount(e.target.value)}
              />
            </label>
            {discountOk ? null : (
              <p className="t-error">
                أعلى خصم مسموح لك {MAX_DISCOUNT}%. اطلب موافقة المشرف لأكثر منه
              </p>
            )}
            <div className="pos-row pos-muted">
              <span>قبل الضريبة</span>
              <span className="t-num">{money(priced?.net ?? '0')}</span>
            </div>
            <div className="pos-row pos-muted">
              <span>ضريبة القيمة المضافة</span>
              <span className="t-num">{money(priced?.tax ?? '0')}</span>
            </div>
            <div className="pos-row pos-grand">
              <span>الإجمالي</span>
              <span className="t-num" data-testid="total">
                {money(total)} <small>{currencyLabel(config.currency)}</small>
              </span>
            </div>
            <div className="pos-actions">
              <button
                type="button"
                className="t-btn t-btn-secondary"
                disabled={!cart.length}
                onClick={() => void hold()}
              >
                تعليق
              </button>
              <button
                type="button"
                className="t-btn t-btn-danger-quiet"
                disabled={!cart.length}
                onClick={reset}
              >
                إلغاء البيع
              </button>
              <button
                type="button"
                className="t-btn t-btn-primary t-btn-lg pos-pay"
                disabled={!canPay}
                onClick={() => {
                  setTender('');
                  setOpen({ kind: 'pay' });
                }}
              >
                دفع نقدي (F9)
              </button>
            </div>
          </div>
        </aside>
      </div>

      {open?.kind === 'pay' ? (
        <Dialog
          title="دفع نقدي"
          onClose={closeDialog}
          footer={
            <>
              <button type="button" className="t-btn t-btn-secondary" onClick={closeDialog}>
                رجوع
              </button>
              <button
                type="button"
                className="t-btn t-btn-primary"
                disabled={!enough || busy}
                onClick={() => void confirmPay()}
              >
                تأكيد الدفع
              </button>
            </>
          }
        >
          <div className="pos-row pos-grand">
            <span>المطلوب</span>
            <span className="t-num">{money(total)}</span>
          </div>
          <label className="t-label" htmlFor="tender">
            المبلغ المستلم
          </label>
          <input
            id="tender"
            className="t-input t-num"
            inputMode="decimal"
            autoFocus
            value={tender}
            placeholder={money(total)}
            onChange={(e) => setTender(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void confirmPay()}
          />
          <div className="pos-quick">
            {quick.map((v) => (
              <button
                type="button"
                className="t-btn t-btn-secondary t-btn-sm t-num"
                key={v}
                onClick={() => setTender(v)}
              >
                {v === total ? 'المبلغ بالضبط' : money(v)}
              </button>
            ))}
          </div>
          {tendered !== null ? (
            <div className={`pos-change ${enough ? 'is-ok' : 'is-bad'}`}>
              <span>{enough ? 'الباقي للعميل' : 'ناقص'}</span>
              <span className="t-num">
                {money(enough ? sub(tendered, total) : sub(total, tendered))}
              </span>
            </div>
          ) : null}
        </Dialog>
      ) : null}

      {open?.kind === 'receipt' ? (
        <Dialog
          title={
            !open.fresh
              ? `إيصال ${open.number}`
              : open.data.returnOf
                ? 'تم تسجيل المرتجع'
                : 'تم البيع'
          }
          onClose={closeDialog}
          footer={
            <>
              <button type="button" className="t-btn t-btn-secondary" onClick={print}>
                طباعة
              </button>
              <button type="button" className="t-btn t-btn-primary" autoFocus onClick={closeDialog}>
                بيع جديد
              </button>
            </>
          }
        >
          <div ref={receiptRef}>
            <Receipt number={open.number} data={open.data} config={config} />
          </div>
        </Dialog>
      ) : null}

      {open?.kind === 'return' ? (
        <ReturnDialog
          store={store}
          call={call}
          config={config}
          beforeFind={sync}
          onClose={closeDialog}
          onFail={(err) => notSaved(err, 'المرتجع')}
          onDone={(number, data) => {
            setOpen({ kind: 'receipt', number, data, fresh: true });
            void refresh();
            void sync();
          }}
        />
      ) : null}

      {open?.kind === 'receipts' ? (
        <Dialog
          title="آخر الإيصالات"
          onClose={closeDialog}
          footer={
            <>
              <button
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() => setOpen({ kind: 'print' })}
              >
                إعدادات الطباعة
              </button>
              <button type="button" className="t-btn t-btn-primary" onClick={closeDialog}>
                إغلاق
              </button>
            </>
          }
        >
          {sales.length ? (
            <div className="pos-lines pos-receipt-list">
              {sales
                .slice(-RECENT)
                .reverse()
                .map((s) => {
                  const number = `${config.deviceCode}-${s.seq}`;
                  const data = s.receipt as ReceiptData;
                  return (
                    <button
                      type="button"
                      className="pos-receipt-row"
                      key={s.seq}
                      onClick={() => setOpen({ kind: 'receipt', number, data, fresh: false })}
                    >
                      <b className="t-num">{number}</b>
                      <span className="pos-muted t-num">{formatDateTime(s.soldAt)}</span>
                      {s.kind === 'return' ? <span className="t-badge">مرتجع</span> : null}
                      <span className="pos-spacer" />
                      <b className="t-num">{money(s.total)}</b>
                    </button>
                  );
                })}
            </div>
          ) : (
            <p className="pos-empty">لا توجد إيصالات على هذا الجهاز</p>
          )}
        </Dialog>
      ) : null}

      {open?.kind === 'print' ? (
        <Dialog
          title="إعدادات الطباعة"
          onClose={closeDialog}
          footer={
            <button type="button" className="t-btn t-btn-primary" onClick={closeDialog}>
              تم
            </button>
          }
        >
          <SelectField
            label="عرض ورق الطابعة"
            value={printing.paper}
            onChange={(e) =>
              savePrinting({ ...printing, paper: e.target.value === '58' ? 58 : 80 })
            }
          >
            <option value={80}>80 مم</option>
            <option value={58}>58 مم</option>
          </SelectField>
          <label className="t-check">
            <input
              type="checkbox"
              checked={printing.auto}
              onChange={(e) => savePrinting({ ...printing, auto: e.target.checked })}
            />
            اطبع الإيصال تلقائيًا بعد كل عملية
          </label>
          <p className="pos-muted" style={{ margin: 0 }}>
            اختر الطابعة الحرارية كطابعة افتراضية على الجهاز. للطباعة بدون نافذة المتصفح، شغّل Chrome
            أو Edge بالخيار <bdi dir="ltr">--kiosk-printing</bdi>.
          </p>
        </Dialog>
      ) : null}

      {open?.kind === 'held' ? (
        <Dialog
          title="المبيعات المعلّقة"
          onClose={closeDialog}
          footer={
            <button type="button" className="t-btn t-btn-secondary" onClick={closeDialog}>
              إغلاق
            </button>
          }
        >
          {held.length ? (
            held.map((h, i) => (
              <button
                type="button"
                className="t-btn t-btn-secondary"
                key={h.at}
                onClick={() => resume(i)}
              >
                {h.cart.reduce((a, l) => a + l.qty, 0)} قطعة، الساعة{' '}
                {new Date(h.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
              </button>
            ))
          ) : (
            <p className="pos-empty">لا توجد مبيعات معلّقة</p>
          )}
        </Dialog>
      ) : null}

      {open?.kind === 'close' ? (
        <Dialog
          title="إغلاق الوردية"
          onClose={closeDialog}
          footer={
            <>
              <button type="button" className="t-btn t-btn-secondary" onClick={closeDialog}>
                رجوع
              </button>
              <button
                type="button"
                className="t-btn t-btn-primary"
                disabled={parseAmount(counted) === null || busy}
                onClick={() => void confirmClose()}
              >
                إغلاق الوردية
              </button>
            </>
          }
        >
          {pending ? (
            <p className="t-badge is-warn">{pending} عملية لم تُزامن بعد. الإغلاق يحتاج إنترنت</p>
          ) : null}
          <div className="pos-row">
            <span>مبيعات نقدية في الوردية ({sold.length})</span>
            <span className="t-num">{money(sumOf(sold))}</span>
          </div>
          {returned.length ? (
            <div className="pos-row">
              <span>مرتجعات نقدية في الوردية ({returned.length})</span>
              <span className="t-num">{money(sub('0', sumOf(returned)))}</span>
            </div>
          ) : null}
          <label className="t-label" htmlFor="counted">
            النقد المعدود في الصندوق
          </label>
          <input
            id="counted"
            className="t-input t-num"
            inputMode="decimal"
            autoFocus
            value={counted}
            onChange={(e) => setCounted(e.target.value)}
          />
        </Dialog>
      ) : null}

      {open?.kind === 'closed' ? (
        <Dialog
          title="أُغلقت الوردية"
          onClose={onShiftClosed}
          footer={
            <button type="button" className="t-btn t-btn-primary" onClick={onShiftClosed}>
              فتح وردية جديدة
            </button>
          }
        >
          <div className="pos-row">
            <span>المتوقع</span>
            <span className="t-num">{money(open.result.expected)}</span>
          </div>
          <div className="pos-row">
            <span>المعدود</span>
            <span className="t-num">{money(open.result.counted)}</span>
          </div>
          <div className="pos-row pos-strong">
            <span>الفرق</span>
            <span className="t-num">{money(open.result.difference)}</span>
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}
