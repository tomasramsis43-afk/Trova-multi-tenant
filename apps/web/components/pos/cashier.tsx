'use client';

import Link from 'next/link';
import { add, compare, isZero, mul, roundToCurrency, sub } from '@trova/money';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { currencyLabel, formatAmount, formatDateTime } from '../../lib/format';
import { ApiError } from '../../lib/api';
import { messageFor } from '../../lib/errors';
import {
  filterCatalog,
  findByCode,
  findByPlu,
  parseScale,
  piecesOf,
  findBySerial,
  isTracked,
  lineKey,
  sameDrugs,
  tiles,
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
  orderTitleText,
  type OrderLink,
  type TillOrder,
} from '../../lib/pos/orders';
import { isExpired, lotsLeft, unitsOf } from '../../lib/pos/lots';
import { DEFAULT_PRINT, printReceipt, type PrintSettings } from '../../lib/pos/print';
import {
  discountLines,
  maxPoints,
  redeemPoints,
  type Loyalty,
  lineTotal,
  priceSale,
  SaleError,
  shelfPrice,
  withOffers,
} from '../../lib/pos/sale';
import { closeShift, retireDevice, type Call, type ShiftResult } from '../../lib/pos/shift';
import type { DeviceRecord, PosStore, StoredSale } from '../../lib/pos/store';
import { reserveBlock, syncPending, type Post } from '../../lib/pos/sync';
import { Dialog, SelectField } from '../ui';
import { ThemeToggle } from '../../app/theme-toggle';
import { AlternativesDialog } from './alternatives-dialog';
import { Warnings, warningsAmong, type Interaction } from '../pharmacy/interactions';
import { EMPTY_RX, RxFields, rxBody, rxComplete, type Rx } from '../pharmacy/rx-fields';
import { LotDialog } from './lot-dialog';
import { OrdersDialog } from './orders-dialog';
import { StyleDialog } from './style-dialog';
import { PayDialog, type Paid } from './pay-dialog';
import { Receipt } from './receipt';
import { ReturnDialog } from './return-dialog';
import { tr, trx } from '../../lib/i18n';
import { latin } from '../sales/common';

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
  /** The loyalty member on it. */
  phone?: string;
  rx?: Rx;
  patientPhone?: string;
}

type Open =
  | { kind: 'pay' }
  /** Choosing the batch or serial of a tracked item. */
  | { kind: 'lot'; item: CatalogItem }
  | { kind: 'style'; styleId: string }
  /** Other medicines with the same ingredient. */
  | { kind: 'alternatives'; item: CatalogItem; outOfStock?: boolean }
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
const NO_INTERACTIONS: Interaction[] = [];
const NO_REFRESH = async () => false;

// From the catalogue as last fetched, not from a cart held since yesterday.
const offersOf = (catalog: CatalogItem[]) => (itemId: string) =>
  catalog.find((i) => i.id === itemId)?.offers;

export function Cashier({
  store,
  call,
  catalog,
  catalogSince = 1,
  config,
  returns = false,
  methods = NO_METHODS,
  restaurant = false,
  scalePrefix = null,
  loyalty = null,
  pharmacyRx = false,
  interactions = NO_INTERACTIONS,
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
  /** The first digits of the labels the company's scale prints. */
  scalePrefix?: string | null;
  /** The company's loyalty rates; null while it has none. */
  loyalty?: Loyalty | null;
  /** The server takes prescription and recipient data on a sale. */
  pharmacyRx?: boolean;
  interactions?: Interaction[];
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
  /** The loyalty member on this sale, the balance last asked for, and whether to spend it. */
  const [phone, setPhone] = useState('');
  const [balance, setBalance] = useState<number | null>(null);
  const [spend, setSpend] = useState(false);
  const [lookupFailed, setLookupFailed] = useState(false);
  const [rx, setRx] = useState<Rx>(EMPTY_RX);
  const [patientPhone, setPatientPhone] = useState('');
  /** Counts balance questions, so a late answer is not applied to someone else. */
  const asked = useRef(0);
  /** Set while the cart pays a restaurant order: its items and quantities are then fixed. */
  const [order, setOrder] = useState<OrderLink | null>(null);
  const [counted, setCounted] = useState('');
  const [held, setHeld] = useState<Held[]>([]);
  const [open, setOpen] = useState<Open | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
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
  const member = loyalty && /^\d{7,15}$/.test(phone) ? phone : null;
  const { priced, points } = useMemo(() => {
    if (cart.length === 0) return { priced: null, points: 0 };
    const offered = withOffers(toCartLines(cart), offersOf(catalog), config.currency);
    const lines = discountOk ? discountLines(offered, discount || '0', config.currency) : offered;
    const points =
      member && spend && loyalty && balance
        ? maxPoints(lines, balance, loyalty.pointValue, config.currency)
        : 0;
    const spent = loyalty
      ? redeemPoints(lines, points, loyalty.pointValue, config.currency)
      : lines;
    // A cart worth nothing (a free item alone) cannot be sold; it must not take the screen down.
    try {
      return { priced: priceSale(spent, config.currency), points };
    } catch (err) {
      if (err instanceof SaleError && err.code === 'ZERO_VALUE') return { priced: null, points: 0 };
      throw err;
    }
  }, [cart, catalog, discount, discountOk, config.currency, member, spend, loyalty, balance]);
  const total = priced?.total ?? '0';
  // The box adds up in what the customer pays: before the discount, the discount, the total.
  const beforeDiscount = add('0', ...toCartLines(cart).map((l) => lineTotal(l, config.currency)));
  const discounted = priced ? sub(beforeDiscount, total) : '0';
  const pieces = piecesOf(cart);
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
  // From the catalogue as last fetched: a medicine marked controlled since counts.
  const drugOfLine = (l: CartItem) => (catalog.find((c) => c.id === l.item.id) ?? l.item).drug;
  const rxAsked = pharmacyRx && cart.some((l) => drugOfLine(l)?.prescription);
  const rxNeeded = pharmacyRx && cart.some((l) => drugOfLine(l)?.controlled);
  const rxShort = rxNeeded && !rxComplete(rx);
  // Typed for one customer: gone with the medicine it was for, so it cannot follow to the next.
  if (!rxAsked && !rxNeeded && rx !== EMPTY_RX) setRx(EMPTY_RX);
  const medicines = cart.flatMap((l) => {
    const parts = drugOfLine(l)?.parts;
    return parts ? [{ name: l.item.nameAr, parts }] : [];
  });
  const interacting = warningsAmong(medicines, interactions);
  if (!medicines.length && patientPhone) setPatientPhone('');
  const canPay = priced !== null && discountOk && canSign && !short && !badLink && !rxShort;
  const LOCKED = tr('الأصناف مقفلة أثناء دفع طلب. ألغِ ربط الطلب لتبدأ بيعًا آخر.');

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
    const step = item.tracking === 'serial' ? 1 : (item.drug?.scanQty ?? 1);
    const line: CartItem = { item, qty: 1, ...(lotCode !== undefined ? { lotCode } : {}) };
    const same = cart.find((l) => lineKey(l) === lineKey(line));
    const room = roomFor(line) - (same?.qty ?? 0);
    // Less than a whole pack is left: add what there is, and say so.
    const short = step > 1 && room < step;
    if (same) {
      setQty(same, same.qty + step);
    } else {
      line.qty = Math.max(1, Math.min(step, roomFor(line)));
    }
    const note = short
      ? tr('أضيف {n} {unit} فقط من {name}، أقل من عبوة.', {
          n: Math.max(0, room),
          unit: item.baseUnit,
          name: item.nameAr,
        })
      : '';
    if (same) return setMessage(note);
    // The server takes at most this many lines in one sale.
    if (cart.length >= MAX_LINES) {
      return setMessage(tr('الحد الأقصى {max} سطر في الفاتورة الواحدة.', { max: MAX_LINES }));
    }
    setCart((c) => [...c, line]);
    sayPrescription(item);
    if (note) setMessage(note);
  }
  function sayPrescription(item: CatalogItem) {
    if (item.drug?.prescription) {
      setMessage(tr('{name} يصرف بوصفة طبية، تأكد منها.', { name: item.nameAr }));
    }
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
      // Out of stock: what else has the same ingredient.
      if (!lots.length && sameDrugs(catalog, item).length) {
        setMessage('');
        return setOpen({ kind: 'alternatives', item, outOfStock: true });
      }
    }
    setMessage('');
    setOpen({ kind: 'lot', item });
  }
  function addWeighed(item: CatalogItem, qty: number) {
    if (order) return setMessage(LOCKED);
    if (isTracked(item)) return setMessage(tr('لا يُباع صنف له تشغيلة أو رقم تسلسلي بالميزان.'));
    if (cart.length >= MAX_LINES) {
      return setMessage(tr('الحد الأقصى {max} سطر في الفاتورة الواحدة.', { max: MAX_LINES }));
    }
    setMessage('');
    setCart((c) => [...c, { item, qty, weighed: crypto.randomUUID() }]);
    sayPrescription(item);
  }
  function addSerial(item: CatalogItem, code: string) {
    const lot = lotsLeft(item, sales, catalogSince, cart).find((l) => l.code === code);
    if (!lot) return setMessage(tr('الرقم التسلسلي {code} في السلة أو تم بيعه.', { code }));
    if (isExpired(lot)) return setMessage(tr('انتهت صلاحية {code}، ولا يمكن بيعه.', { code }));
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
    const label = byCode || !scalePrefix ? null : parseScale(query, scalePrefix);
    if (label) {
      const named = findByPlu(catalog, label.plu);
      if (!named) {
        setMessage(tr('لا يوجد صنف برقم الميزان {plu}.', { plu: label.plu }));
      } else addWeighed(named, label.qty);
      return setQuery('');
    }
    const item = byCode ?? (list.length === 1 ? list[0]! : null);
    const styleId = list[0]?.style?.id;
    if (!item && styleId && list.every((i) => i.style?.id === styleId)) {
      setQuery('');
      return setOpen({ kind: 'style', styleId });
    }
    if (!item) return setMessage(tr('لا يوجد صنف بهذا الاسم أو الباركود.'));
    addItem(item);
    setQuery('');
  }
  function reset() {
    setMember('');
    setRx(EMPTY_RX);
    setPatientPhone('');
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
    ...(phone ? { phone } : {}),
    ...(rxBody(rx) ? { rx } : {}),
    ...(patientPhone ? { patientPhone } : {}),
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
    setMember(sale.phone ?? '');
    setRx(sale.rx ?? EMPTY_RX);
    setPatientPhone(sale.patientPhone ?? '');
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
        return tr(
          'لا يمكن بيع هذه الأصناف من الكاشير: {names}. تأكد أن لها سعر بيع ورمز ضريبة وأنها غير متتبعة.',
          { names: made.names.join(tr('، ')) },
        );
      }
      return made.reason === 'empty'
        ? tr('اختر صنفًا واحدًا على الأقل.')
        : tr('الأصناف كثيرة على فاتورة واحدة. ادفع الطلب على دفعتين.');
    }
    // An ordinary sale on screen is put aside, not lost. A linked one is simply replaced.
    if (cart.length > 0 && !order) await saveHeld([...held, onScreen()]);
    setMember('');
    setRx(EMPTY_RX);
    setPatientPhone('');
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
    else setMessage(tr('طلبات المطعم غير متاحة على هذا الجهاز. اتصل بالإنترنت ثم أعد فتح الشاشة.'));
    onOrderOpened?.();
  }, [openOrder, restaurant, onOrderOpened]);

  function notSaved(err: unknown, what: string) {
    setMessage(
      err instanceof Error && err.message === 'NUMBER_RANGE_EXHAUSTED'
        ? tr('نفدت أرقام الفواتير المحجوزة. اتصل بالإنترنت لحجز أرقام جديدة.')
        : tr('تعذّر حفظ {what} على الجهاز. لم يُسجل شيء.', { what }),
    );
    setOpen(null);
  }

  /** Another member (or none): whatever was asked about the one before is dropped. */
  function setMember(value: string) {
    asked.current += 1;
    setPhone(value);
    setBalance(null);
    setSpend(false);
    setLookupFailed(false);
  }

  async function lookUp() {
    if (!member) return;
    const mine = ++asked.current;
    setLookupFailed(false);
    try {
      const d = await store.loadDevice();
      // Sales still waiting on this till would change the balance.
      await sync();
      const found = await (call as Call)<{ points: number }>(
        `/v1/pos/devices/${d!.deviceId}/loyalty?phone=${member}`,
      );
      // Not for a phone typed since, nor under a payment already on screen.
      if (mine === asked.current && !openRef.current) setBalance(found.points);
    } catch {
      if (mine === asked.current) setLookupFailed(true);
    }
  }

  async function confirmPay(paid: Paid) {
    // A second Enter must not take the same money twice.
    if (!priced || badLink || paying.current) return;
    paying.current = true;
    setBusy(true);
    try {
      const asTyped = toCartLines(cart);
      const data: ReceiptData = {
        at: new Date().toISOString(),
        lines: cart.map((l, i) => ({
          name: l.item.nameAr,
          ...(l.lotCode !== undefined ? { lot: l.lotCode } : {}),
          qty: l.qty,
          unitPrice: asTyped[i]!.unitPrice,
          ...(asTyped[i]!.priceIncludesTax ? { priceIncludesTax: true as const } : {}),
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
        ...(member && loyalty
          ? {
              loyalty: {
                used: points,
                earned: Math.floor(Number(mul(priced.total, loyalty.earnRate))),
              },
            }
          : {}),
        companyName: config.companyName,
        vatNumber: config.vatNumber,
        taxQr: config.taxQr,
        legalName: config.legalName,
      };
      const discountedLines = discountLines(
        withOffers(toCartLines(cart), offersOf(catalog), config.currency),
        discount || '0',
        config.currency,
      );
      const lines = loyalty
        ? redeemPoints(discountedLines, points, loyalty.pointValue, config.currency)
        : discountedLines;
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
        ...(member ? { loyalty: { phone: member, ...(points ? { points } : {}) } } : {}),
        // Only with a medicine that calls for it: nothing is left over from another sale.
        ...((rxAsked || rxNeeded) && rxBody(rx) ? { rx: rxBody(rx) } : {}),
        ...(pharmacyRx && /^\d{7,15}$/.test(patientPhone) ? { patientPhone } : {}),
      });
      reset();
      setOpen({ kind: 'receipt', number: `${config.deviceCode}-${sale.seq}`, data, fresh: true });
      // On screen at once: with a poor network the sync can take long.
      void refresh();
      void sync();
    } catch (err) {
      notSaved(err, tr('البيع', undefined, 'what'));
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
          ? tr('توجد مبيعات لم تصل إلى الخادم. اتصل بالإنترنت ثم أعد الإغلاق.')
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

  const [category, setCategory] = useState<string | null>(null);
  const closeDialog = useCallback(() => setOpen(null), []);
  const money = (v: string) => formatAmount(v);
  // Categories arrive with the catalogue; a saved or older one has none, and no chips show.
  const categories = [
    ...new Map(catalog.flatMap((i) => (i.category ? [[i.category.id, i.category]] : []))).values(),
  ];
  const chosenCategory = categories.some((c) => c.id === category) ? category : null;
  const list = filterCatalog(catalog, query).filter(
    (i) => !chosenCategory || i.category?.id === chosenCategory,
  );
  /** A model's price, or its cheapest one where sizes or colours differ. */
  const priceOfModel = (items: CatalogItem[]) => {
    const prices = items.map((i) => shelfPrice(i, config.currency));
    const least = prices.reduce((a, b) => (compare(b, a) < 0 ? b : a));
    return prices.every((p) => compare(p, least) === 0)
      ? money(least)
      : tr('من {price}', { price: money(least) });
  };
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
          {online ? tr('متصل') : tr('بدون إنترنت')}
        </span>
        <span className={`t-badge ${pending ? 'is-warn' : ''}`}>
          {tr('بانتظار المزامنة {n}', { n: pending })}
        </span>
        {problems ? (
          <span className="t-badge is-bad">{tr('عمليات تحتاج مراجعة {n}', { n: problems })}</span>
        ) : null}
        {range?.low ? (
          <span className="t-badge is-warn">{tr('متبقي {n} رقم فاتورة', { n: range.left })}</span>
        ) : null}
        <ThemeToggle />
        {/* Leaving drops the cart, and offline only the till itself is on the device. */}
        {online && !cart.length ? (
          <Link className="t-btn t-btn-ghost t-btn-sm" href="/">
            {tr('البرنامج')}
          </Link>
        ) : null}
        <button
          type="button"
          className="t-btn t-btn-secondary t-btn-sm"
          onClick={() => setOpen({ kind: 'receipts' })}
        >
          {tr('الإيصالات')}
        </button>
        <button type="button" className="t-btn t-btn-secondary t-btn-sm" onClick={onLock}>
          {tr('قفل الشاشة')}
        </button>
        <button
          type="button"
          className="t-btn t-btn-secondary t-btn-sm"
          onClick={() => {
            setCounted('');
            setOpen({ kind: 'close' });
          }}
        >
          {tr('إغلاق الوردية')}
        </button>
      </header>

      {refused ? (
        <div className="pos-message" role="alert">
          <p>
            {tr(
              'رفض الخادم عملية بيع، فتوقف البيع على هذا الجهاز. المبيعات محفوظة عليه: لا تمسح بيانات المتصفح. يستطيع المدير من هنا حفظها على الخادم وإيقاف الجهاز ثم تسجيله من جديد.',
            )}
          </p>
          {retiring ? (
            <>
              <p>
                {tr(
                  'تُحفظ العمليات غير المرسلة في «إدارة نقاط البيع» ليسجلها المدير يدويًا، ونقديتها لا تدخل في جرد هذه الوردية. اعرف المبلغ من «الإيصالات» قبل المتابعة.',
                )}
              </p>
              <button
                type="button"
                className="t-btn t-btn-danger"
                disabled={busy}
                onClick={() => void retire()}
              >
                {tr('تأكيد الإيقاف')}
              </button>{' '}
              <button
                type="button"
                className="t-btn t-btn-ghost"
                onClick={() => setRetiring(false)}
              >
                {tr('تراجع')}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => setRetiring(true)}
            >
              {tr('إيقاف الجهاز وتسجيله من جديد')}
            </button>
          )}
        </div>
      ) : null}
      {worthless ? (
        <p className="pos-message" role="alert">
          {tr('قيمة الفاتورة صفر، ولا يمكن إتمام بيعها. أضف صنفًا له سعر.')}
        </p>
      ) : null}
      {short ? (
        <p className="pos-message" role="alert">
          {tr('الكمية المتاحة من {name} ({code}) لا تكفي. عدّل الكمية أو اختر رقمًا آخر.', {
            name: short.item.nameAr,
            code: short.lotCode ?? '',
          })}
        </p>
      ) : null}
      {badLink ? (
        <p className="pos-message" role="alert">
          {tr('لا يمكن دفع هذا الطلب من الجهاز الآن. ألغِ ربط الطلب ثم أعد تحميله من «الطلبات».')}
        </p>
      ) : null}
      {message ? (
        <p className="pos-message" role="alert">
          {message}
        </p>
      ) : null}

      <div className="pos-main">
        <section className="pos-panel" aria-label={tr('الأصناف')}>
          <div className="pos-finder">
            <input
              ref={searchRef}
              type="search"
              className="t-input"
              autoFocus
              autoComplete="off"
              aria-label={tr('الباركود أو اسم الصنف')}
              placeholder={tr('الباركود أو اسم الصنف (F2)')}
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
          {categories.length ? (
            <div className="t-row" style={{ flexWrap: 'wrap' }}>
              {[null, ...categories].map((c) => (
                <button
                  type="button"
                  key={c?.id ?? 'all'}
                  className={`t-btn t-btn-sm ${
                    chosenCategory === (c?.id ?? null) ? 't-btn-secondary' : 't-btn-ghost'
                  }`}
                  aria-pressed={chosenCategory === (c?.id ?? null)}
                  onClick={() => setCategory(c?.id ?? null)}
                >
                  {c ? c.nameAr : tr('الكل')}
                </button>
              ))}
            </div>
          ) : null}
          {list.length ? (
            <div className="pos-items">
              {tiles(list).map((tile) => {
                if (tile.kind === 'style') {
                  const first = tile.items[0]!;
                  const style = first.style!;
                  return (
                    <button
                      type="button"
                      className="pos-item"
                      key={style.id}
                      disabled={order !== null}
                      onClick={() => setOpen({ kind: 'style', styleId: style.id })}
                    >
                      <b>{style.nameAr}</b>
                      <small>{tr('اختر المقاس واللون')}</small>
                      <span className="pos-price t-num">{priceOfModel(tile.items)}</span>
                    </button>
                  );
                }
                const i = tile.item;
                return (
                  <button
                    type="button"
                    className="pos-item"
                    key={i.id}
                    disabled={order !== null}
                    onClick={() => addItem(i)}
                  >
                    <b>{i.nameAr}</b>
                    <small className="t-num">{i.barcode ?? i.sku}</small>
                    {i.drug?.prescription ? <small>{tr('بوصفة طبية')}</small> : null}
                    <span className="pos-price t-num">{money(shelfPrice(i, config.currency))}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="pos-empty">
              {catalog.length
                ? tr('لا يوجد صنف بهذا الاسم أو الباركود')
                : tr('لا توجد أصناف للبيع. أضف سعر بيع ورمز ضريبة للأصناف ثم أعد فتح الشاشة.')}
            </p>
          )}
        </section>

        <aside className="pos-panel pos-sale" aria-label={tr('البيع الحالي')}>
          <div className="pos-sale-head">
            <b>{order ? orderTitleText(order) : tr('بيع جديد')}</b>
            <span className="t-badge">
              {pieces === 1 ? tr('{n} قطعة', { n: pieces }, 'one') : tr('{n} قطعة', { n: pieces })}
            </span>
            <span className="pos-spacer" />
            {restaurant ? (
              <button
                type="button"
                className="t-btn t-btn-secondary t-btn-sm"
                disabled={!canSign}
                onClick={() => setOpen({ kind: 'orders' })}
              >
                {tr('الطلبات')}
              </button>
            ) : null}
            {returns ? (
              <button
                type="button"
                className="t-btn t-btn-secondary t-btn-sm"
                disabled={!canSign}
                onClick={() => setOpen({ kind: 'return' })}
              >
                {tr('مرتجع')}
              </button>
            ) : null}
            <button
              type="button"
              className="t-btn t-btn-secondary t-btn-sm"
              onClick={() => setOpen({ kind: 'held' })}
            >
              {tr('المعلّقة')}
              {held.length ? ` (${held.length})` : ''}
            </button>
          </div>
          {order ? (
            <div className="pos-linked">
              <span className="pos-muted">{tr('الأصناف من الطلب ولا تُعدّل هنا.')}</span>
              <button type="button" className="pos-remove" onClick={reset}>
                {tr('إلغاء ربط الطلب')}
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
                      {!order && sameDrugs(catalog, item).length ? (
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          onClick={() => setOpen({ kind: 'alternatives', item })}
                        >
                          {tr('البدائل')}
                        </button>
                      ) : null}
                      {lotCode !== undefined ? (
                        <div className="pos-muted">
                          {item.tracking === 'serial' ? tr('رقم تسلسلي') : tr('تشغيلة')}{' '}
                          <bdi className="t-num">{lotCode}</bdi>
                        </div>
                      ) : null}
                      <div className="pos-muted t-num">
                        {money(shelfPrice(item, config.currency))} × {qty}
                        {line.weighed ? ` ${item.baseUnit}` : ''}
                      </div>
                      {!order && !line.weighed
                        ? drugOfLine(line)?.packs?.map((p) => (
                            <button
                              type="button"
                              key={p.unit}
                              className="t-btn t-btn-ghost t-btn-sm"
                              disabled={qty + p.factor > roomFor(line)}
                              aria-label={tr('إضافة {unit} من {name}', {
                                unit: p.unit,
                                name: label,
                              })}
                              onClick={() => setQty(line, qty + p.factor)}
                            >
                              + {p.unit} ({p.factor} {item.baseUnit})
                            </button>
                          ))
                        : null}
                    </div>
                    <b className="t-num">
                      {money(lineTotal(toCartLines([line])[0]!, config.currency))}
                    </b>
                    {order || item.tracking === 'serial' || line.weighed ? (
                      <span />
                    ) : (
                      <div className="pos-qty">
                        <button
                          type="button"
                          aria-label={tr('إنقاص {name}', { name: label })}
                          onClick={() => setQty(line, qty - 1)}
                        >
                          −
                        </button>
                        <input
                          className="t-num"
                          inputMode="numeric"
                          aria-label={tr('كمية {name}', { name: label })}
                          value={qty}
                          onChange={(e) =>
                            setQty(line, Number(e.target.value.replace(/\D/g, '')) || 0)
                          }
                        />
                        <button
                          type="button"
                          aria-label={tr('زيادة {name}', { name: label })}
                          disabled={qty >= roomFor(line)}
                          onClick={() => setQty(line, qty + 1)}
                        >
                          +
                        </button>
                      </div>
                    )}
                    {order ? null : (
                      <button type="button" className="pos-remove" onClick={() => setQty(line, 0)}>
                        {tr('حذف')}
                      </button>
                    )}
                  </div>
                );
              })
            ) : (
              <p className="pos-empty">{tr('السلة فارغة. امسح الباركود أو اختر صنفًا')}</p>
            )}
          </div>
          <div className="pos-totals">
            <label className="pos-row">
              <span>{tr('خصم %')}</span>
              <input
                className="t-input t-num pos-disc"
                inputMode="decimal"
                aria-label={tr('نسبة الخصم')}
                aria-invalid={discountOk ? undefined : true}
                value={discount}
                placeholder="0"
                onChange={(e) => setDiscount(e.target.value)}
              />
            </label>
            {discountOk ? null : (
              <p className="t-error">
                {tr('أعلى خصم مسموح لك {max}%. اطلب موافقة المشرف لأكثر منه', {
                  max: MAX_DISCOUNT,
                })}
              </p>
            )}
            {loyalty ? (
              <>
                <label className="pos-row">
                  <span>{tr('جوال العميل (النقاط)')}</span>
                  <input
                    className="t-input t-num"
                    inputMode="numeric"
                    aria-label={tr('جوال العميل (النقاط)')}
                    value={phone}
                    onChange={(e) => {
                      setMember(latin(e.target.value).replace(/\D/g, '').slice(0, 15));
                    }}
                  />
                </label>
                {member ? (
                  <div className="pos-row">
                    <button
                      type="button"
                      className="t-btn t-btn-ghost t-btn-sm"
                      onClick={() => void lookUp()}
                    >
                      {tr('رصيد النقاط')}
                    </button>
                    {balance === null ? null : (
                      <span className="t-num">{tr('{n} نقطة', { n: balance })}</span>
                    )}
                    {balance ? (
                      <label className="t-row">
                        <input
                          type="checkbox"
                          checked={spend}
                          onChange={(e) => setSpend(e.target.checked)}
                        />
                        <span>{tr('استخدم النقاط')}</span>
                      </label>
                    ) : null}
                  </div>
                ) : null}
                {lookupFailed ? (
                  <p className="t-error">{tr('تعذّر معرفة الرصيد. يلزم اتصال بالإنترنت.')}</p>
                ) : null}
                {points ? (
                  <p className="pos-muted">{tr('تُخصم {n} نقطة من هذا البيع.', { n: points })}</p>
                ) : null}
              </>
            ) : null}
            <Warnings list={interacting} />
            {pharmacyRx && medicines.length ? (
              <label className="pos-row">
                <span>{tr('جوال المريض (لملفه الدوائي)')}</span>
                <input
                  className="t-input t-num"
                  inputMode="numeric"
                  aria-label={tr('جوال المريض (لملفه الدوائي)')}
                  placeholder={loyalty ? tr('فارغ = جوال النقاط') : undefined}
                  value={patientPhone}
                  onChange={(e) =>
                    setPatientPhone(latin(e.target.value).replace(/\D/g, '').slice(0, 15))
                  }
                />
              </label>
            ) : null}
            {rxAsked || rxNeeded ? (
              <RxFields value={rx} onChange={setRx} required={rxNeeded} />
            ) : null}
            {isZero(discounted) ? null : (
              <>
                <div className="pos-row pos-muted">
                  <span>{tr('الإجمالي قبل الخصم')}</span>
                  <span className="t-num">{money(beforeDiscount)}</span>
                </div>
                <div className="pos-row pos-muted">
                  <span>{tr('الخصم')}</span>
                  <span className="t-num" data-testid="discounted">
                    {money(discounted)}
                  </span>
                </div>
              </>
            )}
            <div className="pos-row pos-grand">
              <span>{tr('الإجمالي')}</span>
              <span className="t-num" data-testid="total">
                {money(total)} <small>{currencyLabel(config.currency)}</small>
              </span>
            </div>
            <div className="pos-row pos-muted">
              <span>{tr('منها ضريبة القيمة المضافة')}</span>
              <span className="t-num" data-testid="tax-included">
                {money(priced?.tax ?? '0')}
              </span>
            </div>
            <div className="pos-actions">
              <button
                type="button"
                className="t-btn t-btn-secondary"
                disabled={!cart.length}
                onClick={() => void hold()}
              >
                {tr('تعليق')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-danger-quiet"
                disabled={!cart.length}
                onClick={reset}
              >
                {tr('إلغاء البيع')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-primary t-btn-lg pos-pay"
                disabled={!canPay}
                onClick={() => setOpen({ kind: 'pay' })}
              >
                {methods.length ? tr('دفع (F9)') : tr('دفع نقدي (F9)')}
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
          cardBalance={async (code) => {
            const d = await store.loadDevice();
            // Card sales still waiting on this till would change the balance.
            await sync();
            const found = await (call as Call)<{ balance: string }>(
              `/v1/pos/devices/${d!.deviceId}/gift-card?code=${encodeURIComponent(code)}`,
            );
            return found.balance;
          }}
        />
      ) : null}

      {open?.kind === 'alternatives' ? (
        <AlternativesDialog
          item={fresh(open.item)}
          catalog={catalog}
          sales={sales}
          since={catalogSince}
          cart={cart}
          currency={config.currency}
          onPick={(picked) => {
            setOpen(null);
            addItem(picked);
            searchRef.current?.focus();
          }}
          onBatches={open.outOfStock ? () => setOpen({ kind: 'lot', item: open.item }) : undefined}
          onClose={closeDialog}
        />
      ) : null}

      {open?.kind === 'style' && catalog.some((i) => i.style?.id === open.styleId) ? (
        <StyleDialog
          style={catalog.find((i) => i.style?.id === open.styleId)!.style!}
          items={catalog.filter((i) => i.style?.id === open.styleId)}
          currency={config.currency}
          onClose={closeDialog}
          onPick={(picked) => {
            closeDialog();
            addItem(picked);
          }}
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
              ? tr('إيصال {number}', { number: open.number })
              : open.data.returnOf
                ? tr('تم تسجيل المرتجع')
                : tr('تم البيع')
          }
          onClose={closeDialog}
          footer={
            <>
              <button type="button" className="t-btn t-btn-secondary" onClick={print}>
                {tr('طباعة', undefined, 'action')}
              </button>
              <button type="button" className="t-btn t-btn-primary" autoFocus onClick={closeDialog}>
                {tr('بيع جديد')}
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
          onFail={(err) => notSaved(err, tr('المرتجع', undefined, 'what'))}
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
          title={tr('آخر الإيصالات')}
          onClose={closeDialog}
          footer={
            <>
              <button
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() => setOpen({ kind: 'print' })}
              >
                {tr('إعدادات الطباعة')}
              </button>
              <button type="button" className="t-btn t-btn-primary" onClick={closeDialog}>
                {tr('إغلاق')}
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
                      {s.kind === 'return' ? <span className="t-badge">{tr('مرتجع')}</span> : null}
                      <span className="pos-spacer" />
                      <b className="t-num">{money(s.total)}</b>
                    </button>
                  );
                })}
            </div>
          ) : (
            <p className="pos-empty">{tr('لا توجد إيصالات على هذا الجهاز')}</p>
          )}
        </Dialog>
      ) : null}

      {open?.kind === 'print' ? (
        <Dialog
          title={tr('إعدادات الطباعة')}
          onClose={closeDialog}
          footer={
            <button type="button" className="t-btn t-btn-primary" onClick={closeDialog}>
              {tr('تم')}
            </button>
          }
        >
          <SelectField
            label={tr('عرض ورق الطابعة')}
            value={printing.paper}
            onChange={(e) =>
              savePrinting({ ...printing, paper: e.target.value === '58' ? 58 : 80 })
            }
          >
            <option value={80}>{tr('80 مم')}</option>
            <option value={58}>{tr('58 مم')}</option>
          </SelectField>
          <label className="t-check">
            <input
              type="checkbox"
              checked={printing.auto}
              onChange={(e) => savePrinting({ ...printing, auto: e.target.checked })}
            />
            {tr('اطبع الإيصال تلقائيًا بعد كل عملية')}
          </label>
          <p className="pos-muted" style={{ margin: 0 }}>
            {trx(
              'اختر الطابعة الحرارية كطابعة افتراضية على الجهاز. للطباعة بدون نافذة المتصفح، شغّل Chrome أو Edge بالخيار {flag}.',
              { flag: <bdi dir="ltr">--kiosk-printing</bdi> },
            )}
          </p>
        </Dialog>
      ) : null}

      {open?.kind === 'held' ? (
        <Dialog
          title={tr('المبيعات المعلّقة')}
          onClose={closeDialog}
          footer={
            <button type="button" className="t-btn t-btn-secondary" onClick={closeDialog}>
              {tr('إغلاق')}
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
                {h.order ? `${orderTitleText(h.order)}${tr('،')} ` : ''}
                {tr(
                  '{n} قطعة، الساعة {time}',
                  {
                    n: piecesOf(h.cart),
                    time: new Date(h.at).toLocaleTimeString('en-GB', {
                      hour: '2-digit',
                      minute: '2-digit',
                    }),
                  },
                  piecesOf(h.cart) === 1 ? 'one' : undefined,
                )}
              </button>
            ))
          ) : (
            <p className="pos-empty">{tr('لا توجد مبيعات معلّقة')}</p>
          )}
        </Dialog>
      ) : null}

      {open?.kind === 'close' ? (
        <Dialog
          title={tr('إغلاق الوردية')}
          onClose={closeDialog}
          footer={
            <>
              <button type="button" className="t-btn t-btn-secondary" onClick={closeDialog}>
                {tr('رجوع')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-primary"
                disabled={parseAmount(counted) === null || busy}
                onClick={() => void confirmClose()}
              >
                {tr('إغلاق الوردية')}
              </button>
            </>
          }
        >
          {pending ? (
            <p className="t-badge is-warn">
              {tr('{n} عملية لم تُزامن بعد. الإغلاق يحتاج إنترنت', { n: pending })}
            </p>
          ) : null}
          <div className="pos-row">
            <span>{tr('مبيعات نقدية في الوردية ({n})', { n: inCash(sold).length })}</span>
            <span className="t-num">{money(sumOf(sold))}</span>
          </div>
          {inCash(returned).length ? (
            <div className="pos-row">
              <span>{tr('مرتجعات نقدية في الوردية ({n})', { n: inCash(returned).length })}</span>
              <span className="t-num">{money(sub('0', sumOf(returned)))}</span>
            </div>
          ) : null}
          {[...byMethod].map(([name, amount]) => (
            <div className="pos-row pos-muted" key={name}>
              <span>{tr('{name} (خارج الصندوق)', { name })}</span>
              <span className="t-num">{money(amount)}</span>
            </div>
          ))}
          <label className="t-label" htmlFor="counted">
            {tr('النقد المعدود في الصندوق')}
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
          title={tr('أُغلقت الوردية')}
          onClose={onShiftClosed}
          footer={
            <button type="button" className="t-btn t-btn-primary" onClick={onShiftClosed}>
              {tr('فتح وردية جديدة')}
            </button>
          }
        >
          <div className="pos-row">
            <span>{tr('المتوقع')}</span>
            <span className="t-num">{money(open.result.expected)}</span>
          </div>
          <div className="pos-row">
            <span>{tr('المعدود')}</span>
            <span className="t-num">{money(open.result.counted)}</span>
          </div>
          <div className="pos-row pos-strong">
            <span>{tr('الفرق')}</span>
            <span className="t-num">{money(open.result.difference)}</span>
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}
