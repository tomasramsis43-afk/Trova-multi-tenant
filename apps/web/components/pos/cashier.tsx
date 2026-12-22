'use client';

import { add, compare, isZero, mul, roundToCurrency, sub } from '@trova/money';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { currencyLabel, formatAmount, formatDateTime } from '../../lib/format';
import { ApiError } from '../../lib/api';
import { messageFor } from '../../lib/errors';
import {
  filterCatalog,
  findByCode,
  findBySerial,
  isTracked,
  lineKey,
  toCartLines,
  type CartItem,
  type CatalogItem,
} from '../../lib/pos/cart';
import { parseAmount } from '../../lib/pos/amount';
import { checkout, rangeStatus } from '../../lib/pos/checkout';
import {
  MAX_DISCOUNT,
  MAX_LINES,
  type PaymentMethod,
  type PosConfig,
  type ReceiptData,
} from '../../lib/pos/config';
import {
  agrees,
  orderCart,
  orderTitle,
  type OrderLink,
  type TillOrder,
} from '../../lib/pos/orders';
import { isExpired, lotsLeft, unitsOf } from '../../lib/pos/lots';
import { DEFAULT_PRINT, printReceipt, type PrintSettings } from '../../lib/pos/print';
import { discountLines, priceSale, SaleError } from '../../lib/pos/sale';
import { closeShift, retireDevice, type Call, type ShiftResult } from '../../lib/pos/shift';
import type { DeviceRecord, PosStore, StoredSale } from '../../lib/pos/store';
import { reserveBlock, syncPending, type Post } from '../../lib/pos/sync';
import { Dialog, SelectField } from '../ui';
import { ThemeToggle } from '../../app/theme-toggle';
import { LotDialog } from './lot-dialog';
import { OrdersDialog } from './orders-dialog';
import { PayDialog, type Paid } from './pay-dialog';
import { Receipt } from './receipt';
import { ReturnDialog } from './return-dialog';

const SYNC_EVERY_MS = 60_000;
/** Receipts offered for printing again. */
const RECENT = 30;
/** Units on one line. */
const MAX_QTY = 999;

interface Held {
  at: string;
  cart: CartItem[];
  discount: string;
  order?: OrderLink;
}

type Open =
  | { kind: 'pay' }
  /** Choosing the batch or serial of a tracked item. */
  | { kind: 'lot'; item: CatalogItem }
  /** `fresh` when just saved, rather than opened again from the list. */
  | { kind: 'receipt'; number: string; data: ReceiptData; fresh: boolean }
  | { kind: 'receipts' }
  | { kind: 'print' }
  | { kind: 'held' }
  | { kind: 'return' }
  | { kind: 'orders'; orderId?: string }
  | { kind: 'close' }
  | { kind: 'closed'; result: ShiftResult };

const validPercent = (text: string) =>
  text === '' || (/^\d{1,2}(\.\d{1,2})?$/.test(text) && compare(text, String(MAX_DISCOUNT)) <= 0);

const NO_METHODS: PaymentMethod[] = [];
const NO_REFRESH = async () => false;

export function Cashier({
  store,
  call,
  catalog,
  catalogSince = 1,
  config,
  returns = false,
  methods = NO_METHODS,
  restaurant = false,
  openOrder = null,
  onOrderOpened,
  onRefresh = NO_REFRESH,
  onShiftClosed,
  onLock,
}: {
  store: PosStore;
  call: Call;
  catalog: CatalogItem[];
  /** The first sale number the catalogue's quantities do not count yet. */
  catalogSince?: number;
  config: PosConfig;
  /** The server is known to take returns. */
  returns?: boolean;
  /** Ways to pay besides cash. Empty until the server is known to take them. */
  methods?: PaymentMethod[];
  /** The server is known to take restaurant orders. */
  restaurant?: boolean;
  /** An order to show in the orders list as soon as the till is open. */
  openOrder?: string | null;
  onOrderOpened?: () => void;
  /** Fetches the catalogue again; false when it could not. */
  onRefresh?: () => Promise<boolean>;
  onShiftClosed: () => void;
  onLock: () => void;
}) {
  const [cart, setCart] = useState<CartItem[]>([]);
  const [query, setQuery] = useState('');
  const [discount, setDiscount] = useState('');
  /** Set while the cart pays a restaurant order: its items and quantities are then fixed. */
  const [order, setOrder] = useState<OrderLink | null>(null);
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
  const [retiring, setRetiring] = useState(false);
  const syncing = useRef<Promise<void> | null>(null);
  const paying = useRef(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    setSales(await store.listSales());
    setDevice(await store.loadDevice());
  }, [store]);

  const sync = useCallback(() => {
    // A second caller waits for the run under way, so what it reads next is up to date.
    syncing.current ??= (async () => {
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
        await refresh();
      }
    })().finally(() => {
      syncing.current = null;
    });
    return syncing.current;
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
  /** The item as last fetched: a cart, and a held one above all, can be older than that. */
  const fresh = (item: CatalogItem) => catalog.find((i) => i.id === item.id) ?? item;
  /** The units of a line's batch or serial that can still be sold, the rest of the cart aside. */
  const roomFor = (l: CartItem) =>
    l.lotCode === undefined
      ? MAX_QTY
      : Math.min(
          MAX_QTY,
          unitsOf(lotsLeft(fresh(l.item), sales, catalogSince).find((x) => x.code === l.lotCode)),
        );
  const short = cart.find((l) => l.qty > roomFor(l));
  /** A linked cart is signed only as the order's lines bill it, and only when the server takes it. */
  const badLink = order !== null && (!restaurant || !agrees(cart, order));
  const canPay = priced !== null && discountOk && canSign && !short && !badLink;
  const LOCKED = 'الأصناف مقفلة أثناء دفع طلب. ألغِ ربط الطلب لتبدأ بيعًا آخر.';

  function setQty(line: CartItem, qty: number) {
    if (order) return;
    const most = roomFor(line);
    setCart((c) =>
      c
        .map((l) =>
          lineKey(l) === lineKey(line) ? { ...l, qty: Math.max(0, Math.min(most, qty)) } : l,
        )
        .filter((l) => l.qty > 0),
    );
  }
  function addLine(item: CatalogItem, lotCode?: string) {
    if (order) return setMessage(LOCKED);
    setMessage('');
    const line: CartItem = { item, qty: 1, ...(lotCode !== undefined ? { lotCode } : {}) };
    const same = cart.find((l) => lineKey(l) === lineKey(line));
    if (same) return setQty(same, same.qty + 1);
    // The server takes at most this many lines in one sale.
    if (cart.length >= MAX_LINES) {
      return setMessage(`الحد الأقصى ${MAX_LINES} سطر في الفاتورة الواحدة.`);
    }
    setCart((c) => [...c, line]);
  }
  function addItem(item: CatalogItem) {
    if (order) return setMessage(LOCKED);
    if (!isTracked(item)) return addLine(item);
    if (item.tracking === 'batch') {
      // Another unit of the batch already being sold, or of the only one there is.
      const lots = lotsLeft(item, sales, catalogSince, cart).filter(
        (l) => unitsOf(l) > 0 && !isExpired(l),
      );
      const again = lots.find((l) =>
        cart.some((c) => c.item.id === item.id && c.lotCode === l.code),
      );
      const lot = again ?? (lots.length === 1 ? lots[0] : undefined);
      if (lot) return addLine(item, lot.code);
    }
    setMessage('');
    setOpen({ kind: 'lot', item });
  }
  function addSerial(item: CatalogItem, code: string) {
    const lot = lotsLeft(item, sales, catalogSince, cart).find((l) => l.code === code);
    if (!lot) return setMessage(`الرقم التسلسلي ${code} في السلة أو تم بيعه.`);
    if (isExpired(lot)) return setMessage(`انتهت صلاحية ${code}، ولا يمكن بيعه.`);
    addLine(item, code);
  }
  function onSearchEnter() {
    const list = filterCatalog(catalog, query);
    const byCode = findByCode(catalog, query);
    const serial = byCode ? null : findBySerial(catalog, query);
    if (serial) {
      addSerial(serial.item, serial.lotCode);
      return setQuery('');
    }
    const item = byCode ?? (list.length === 1 ? list[0]! : null);
    if (!item) return setMessage('لا يوجد صنف بهذا الاسم أو الباركود.');
    addItem(item);
    setQuery('');
  }
  function reset() {
    setCart([]);
    setDiscount('');
    setOrder(null);
  }
  async function saveHeld(next: Held[]) {
    setHeld(next);
    await store.setMeta('held', next);
  }
  /** The sale on screen, as it is kept aside. */
  const onScreen = (): Held => ({
    at: new Date().toISOString(),
    cart,
    discount,
    ...(order ? { order } : {}),
  });
  async function hold() {
    await saveHeld([...held, onScreen()]);
    reset();
  }
  function resume(i: number) {
    const sale = held[i]!;
    // The sale on screen takes the resumed one's place, so nothing is lost.
    const next =
      cart.length > 0
        ? held.map((h, j) => (j === i ? { ...onScreen(), at: h.at } : h))
        : held.filter((_, j) => j !== i);
    setCart(sale.cart);
    setDiscount(sale.discount);
    setOrder(sale.order ?? null);
    setOpen(null);
    void saveHeld(next);
  }

  /** Makes the chosen lines the cart. Answers why when it cannot. */
  async function loadOrder(
    picked: TillOrder,
    pick: Record<string, number>,
  ): Promise<string | null> {
    let made = orderCart(picked, pick, catalog);
    // An item priced since the catalogue was fetched: fetch it once before giving up.
    if (!made.ok && made.reason === 'missing' && (await onRefresh())) {
      made = orderCart(picked, pick, (await store.getMeta<CatalogItem[]>('catalog')) ?? catalog);
    }
    if (!made.ok) {
      if (made.reason === 'missing') {
        return `لا يمكن بيع هذه الأصناف من الكاشير: ${made.names.join('، ')}. تأكد أن لها سعر بيع ورمز ضريبة وأنها غير متتبعة.`;
      }
      return made.reason === 'empty'
        ? 'اختر صنفًا واحدًا على الأقل.'
        : 'الأصناف كثيرة على فاتورة واحدة. ادفع الطلب على دفعتين.';
    }
    // An ordinary sale on screen is put aside, not lost. A linked one is simply replaced.
    if (cart.length > 0 && !order) await saveHeld([...held, onScreen()]);
    setCart(made.cart);
    setOrder(made.link);
    setDiscount('');
    setMessage('');
    setOpen(null);
    return null;
  }

  useEffect(() => {
    if (!openOrder) return;
    if (restaurant) setOpen({ kind: 'orders', orderId: openOrder });
    else setMessage('طلبات المطعم غير متاحة على هذا الجهاز. اتصل بالإنترنت ثم أعد فتح الشاشة.');
    onOrderOpened?.();
  }, [openOrder, restaurant, onOrderOpened]);

  function notSaved(err: unknown, what: string) {
    setMessage(
      err instanceof Error && err.message === 'NUMBER_RANGE_EXHAUSTED'
        ? 'نفدت أرقام الفواتير المحجوزة. اتصل بالإنترنت لحجز أرقام جديدة.'
        : `تعذّر حفظ ${what} على الجهاز. لم يُسجل شيء.`,
    );
    setOpen(null);
  }

  async function confirmPay(paid: Paid) {
    // A second Enter must not take the same money twice.
    if (!priced || badLink || paying.current) return;
    paying.current = true;
    setBusy(true);
    try {
      const data: ReceiptData = {
        at: new Date().toISOString(),
        lines: cart.map((l, i) => ({
          name: l.item.nameAr,
          ...(l.lotCode !== undefined ? { lot: l.lotCode } : {}),
          qty: l.qty,
          unitPrice: l.item.unitPrice,
          net: priced.lines[i]!.net,
          tax: priced.lines[i]!.tax,
        })),
        discountPercent: discount || '0',
        net: priced.net,
        tax: priced.tax,
        total: priced.total,
        ...(order ? { order: orderTitle(order) } : {}),
        ...(paid.payments.length
          ? { payments: paid.payments.map(({ name, amount }) => ({ name, amount })) }
          : {}),
        tendered: paid.tendered,
        change: paid.change,
        companyName: config.companyName,
        vatNumber: config.vatNumber,
        taxQr: config.taxQr,
        legalName: config.legalName,
      };
      const lines = discountLines(toCartLines(cart), discount || '0', config.currency);
      const { sale } = await checkout(store, {
        lines,
        payments: paid.payments,
        ...(order
          ? {
              order: {
                id: order.id,
                lines: order.lines.map(({ id, qty }) => ({ id, qty })),
              },
            }
          : {}),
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

  async function retire() {
    setBusy(true);
    setMessage('');
    try {
      await retireDevice(store, call);
      // Reloads the screen, which now asks to register the till.
      onShiftClosed();
    } catch (err) {
      setMessage(messageFor(err));
    } finally {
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
  /** The part of a document that went through the drawer. */
  const cashOf = (s: StoredSale) =>
    sub(s.total, add('0', ...((s.receipt as ReceiptData).payments ?? []).map((p) => p.amount)));
  const inCash = (docs: StoredSale[]) => docs.filter((s) => !isZero(cashOf(s)));
  const sumOf = (docs: StoredSale[]) => add('0', ...docs.map(cashOf));
  /** Taken by each other method, less what went back the same way. */
  const byMethod = new Map<string, string>();
  for (const s of shiftSales) {
    for (const p of (s.receipt as ReceiptData).payments ?? []) {
      const amount = s.kind === 'return' ? sub('0', p.amount) : p.amount;
      byMethod.set(p.name, add(byMethod.get(p.name) ?? '0', amount));
    }
  }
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
        <div className="pos-message" role="alert">
          <p>
            رفض الخادم عملية بيع، فتوقف البيع على هذا الجهاز. المبيعات محفوظة عليه: لا تمسح بيانات
            المتصفح. يستطيع المدير من هنا حفظها على الخادم وإيقاف الجهاز ثم تسجيله من جديد.
          </p>
          {retiring ? (
            <>
              <p>
                تُحفظ العمليات غير المرسلة في «إدارة نقاط البيع» ليسجلها المدير يدويًا، ونقديتها لا
                تدخل في جرد هذه الوردية. اعرف المبلغ من «الإيصالات» قبل المتابعة.
              </p>
              <button
                type="button"
                className="t-btn t-btn-danger"
                disabled={busy}
                onClick={() => void retire()}
              >
                تأكيد الإيقاف
              </button>{' '}
              <button
                type="button"
                className="t-btn t-btn-ghost"
                onClick={() => setRetiring(false)}
              >
                تراجع
              </button>
            </>
          ) : (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => setRetiring(true)}
            >
              إيقاف الجهاز وتسجيله من جديد
            </button>
          )}
        </div>
      ) : null}
      {worthless ? (
        <p className="pos-message" role="alert">
          قيمة الفاتورة صفر، ولا يمكن إتمام بيعها. أضف صنفًا له سعر.
        </p>
      ) : null}
      {short ? (
        <p className="pos-message" role="alert">
          الكمية المتاحة من {short.item.nameAr} ({short.lotCode}) لا تكفي. عدّل الكمية أو اختر رقمًا
          آخر.
        </p>
      ) : null}
      {badLink ? (
        <p className="pos-message" role="alert">
          لا يمكن دفع هذا الطلب من الجهاز الآن. ألغِ ربط الطلب ثم أعد تحميله من «الطلبات».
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
                <button
                  type="button"
                  className="pos-item"
                  key={i.id}
                  disabled={order !== null}
                  onClick={() => addItem(i)}
                >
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
            <b>{order ? orderTitle(order) : 'بيع جديد'}</b>
            <span className="t-badge">{pieces} قطعة</span>
            <span className="pos-spacer" />
            {restaurant ? (
              <button
                type="button"
                className="t-btn t-btn-secondary t-btn-sm"
                disabled={!canSign}
                onClick={() => setOpen({ kind: 'orders' })}
              >
                الطلبات
              </button>
            ) : null}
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
          {order ? (
            <div className="pos-linked">
              <span className="pos-muted">الأصناف من الطلب ولا تُعدّل هنا.</span>
              <button type="button" className="pos-remove" onClick={reset}>
                إلغاء ربط الطلب
              </button>
            </div>
          ) : null}
          <div className="pos-lines">
            {cart.length ? (
              cart.map((line) => {
                const { item, qty, lotCode } = line;
                const label = lotCode === undefined ? item.nameAr : `${item.nameAr} ${lotCode}`;
                return (
                  <div className="pos-line" key={lineKey(line)}>
                    <div>
                      <b>{item.nameAr}</b>
                      {lotCode !== undefined ? (
                        <div className="pos-muted">
                          {item.tracking === 'serial' ? 'رقم تسلسلي' : 'تشغيلة'}{' '}
                          <bdi className="t-num">{lotCode}</bdi>
                        </div>
                      ) : null}
                      <div className="pos-muted t-num">
                        {money(item.unitPrice)} × {qty}
                      </div>
                    </div>
                    <b className="t-num">{money(mul(item.unitPrice, String(qty)))}</b>
                    {order || item.tracking === 'serial' ? (
                      <span />
                    ) : (
                      <div className="pos-qty">
                        <button
                          type="button"
                          aria-label={`إنقاص ${label}`}
                          onClick={() => setQty(line, qty - 1)}
                        >
                          −
                        </button>
                        <input
                          className="t-num"
                          inputMode="numeric"
                          aria-label={`كمية ${label}`}
                          value={qty}
                          onChange={(e) =>
                            setQty(line, Number(e.target.value.replace(/\D/g, '')) || 0)
                          }
                        />
                        <button
                          type="button"
                          aria-label={`زيادة ${label}`}
                          disabled={qty >= roomFor(line)}
                          onClick={() => setQty(line, qty + 1)}
                        >
                          +
                        </button>
                      </div>
                    )}
                    {order ? null : (
                      <button type="button" className="pos-remove" onClick={() => setQty(line, 0)}>
                        حذف
                      </button>
                    )}
                  </div>
                );
              })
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
                onClick={() => setOpen({ kind: 'pay' })}
              >
                {methods.length ? 'دفع (F9)' : 'دفع نقدي (F9)'}
              </button>
            </div>
          </div>
        </aside>
      </div>

      {open?.kind === 'pay' ? (
        <PayDialog
          total={total}
          currency={config.currency}
          methods={methods}
          busy={busy}
          onPay={(paid) => void confirmPay(paid)}
          onClose={closeDialog}
        />
      ) : null}

      {open?.kind === 'lot' ? (
        <LotDialog
          item={fresh(open.item)}
          lots={lotsLeft(fresh(open.item), sales, catalogSince, cart)}
          onPick={(code) => {
            addLine(open.item, code);
            setOpen(null);
            searchRef.current?.focus();
          }}
          onRefresh={async () => {
            await sync();
            return onRefresh();
          }}
          onClose={closeDialog}
        />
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
          methods={methods}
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

      {open?.kind === 'orders' ? (
        <OrdersDialog
          store={store}
          call={call}
          orderId={open.orderId}
          beforeFetch={sync}
          onPick={loadOrder}
          onClose={closeDialog}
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
                {h.order ? `${orderTitle(h.order)}، ` : ''}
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
            <span>مبيعات نقدية في الوردية ({inCash(sold).length})</span>
            <span className="t-num">{money(sumOf(sold))}</span>
          </div>
          {inCash(returned).length ? (
            <div className="pos-row">
              <span>مرتجعات نقدية في الوردية ({inCash(returned).length})</span>
              <span className="t-num">{money(sub('0', sumOf(returned)))}</span>
            </div>
          ) : null}
          {[...byMethod].map(([name, amount]) => (
            <div className="pos-row pos-muted" key={name}>
              <span>{name} (خارج الصندوق)</span>
              <span className="t-num">{money(amount)}</span>
            </div>
          ))}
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
