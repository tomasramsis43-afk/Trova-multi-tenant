'use client';

import {
  add,
  compare,
  CURRENCY_DECIMALS,
  div,
  isZero,
  mul,
  round,
  offerDiscounts,
} from '@trova/money';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useSession } from '../../lib/session';
import { can, canCompany } from '../../lib/nav';
import { api, ApiError } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { today } from '../../lib/ledger';
import { spreadDiscount } from '../../lib/spread-discount';
import { activeOffers, type OfferRow } from '../../lib/offers';
import { SALES_ERRORS } from '../../lib/messages/sales';
import { priceSale, SaleError, type PricedSale } from '../../lib/pos/sale';
import { LEADS, type LeadDetail } from '../crm/data';
import { canPickProject, type ProjectRef } from '../projects/data';
import { ProjectSelect } from '../projects/project-select';
import { isRate, rateDoubt, toBase } from '../purchases/fx';
import { Alert, Field, Loading, SelectField } from '../ui';
import { PRICE, QTY } from './amounts';
import { fieldGrid, latin, Messages, qtyText, salesMessage, useAction, useMoney } from './common';
import {
  CUSTOMERS,
  customerLabel,
  findCustomer,
  itemLabel,
  ITEMS,
  PRICE_LISTS,
  useSearchList,
  type Customer,
  type Invoice,
  type Item,
  type ListPrice,
  type Order,
  type TaxCode,
  type Warehouse,
} from './data';
import { foreignMoney } from './fx';
import { tr } from '../../lib/i18n';

// Opened by a click only, so its code waits for it.
const QuickCustomer = dynamic(
  () => import('../journey/quick-customer').then((m) => m.QuickCustomer),
  { ssr: false, loading: () => <Loading /> },
);

export type DocKind = 'invoice' | 'quote' | 'order';

export const DOC_KIND: Record<DocKind, { api: string; one: string; page: (id: string) => string }> =
  {
    invoice: {
      api: '/v1/sales/invoices',
      one: 'فاتورة مبيعات',
      page: (id) => `/sales/invoices/${id}`,
    },
    quote: {
      api: '/v1/sales/quotes',
      one: 'عرض سعر',
      page: (id) => `/sales/orders/${id}?kind=quote`,
    },
    order: {
      api: '/v1/sales/orders',
      one: 'أمر بيع',
      page: (id) => `/sales/orders/${id}?kind=order`,
    },
  };

interface Line {
  key: number;
  itemId: string;
  description: string;
  qty: string;
  unitPrice: string;
  discount: string;
  /** The discount came from an offer: it goes when what it was worked out from changes. */
  fromOffer?: boolean;
  /** `unitPrice` and `discount` are what the customer pays, with the tax inside. */
  gross: boolean;
  taxCodeId: string;
  lotCode: string;
  /** Another unit of the item; empty for the base unit. qty and unitPrice are in this unit. */
  unit: string;
  factor: string;
  /** The price was filled in and not typed, so it follows the customer's price list. */
  autoPrice?: boolean;
  /** Loaded from a saved document: its price is converted when the unit is changed. */
  saved?: { unitPrice: string; factor: string };
  /** The last change of mode, so switching back gives exactly what was there. */
  switched?: {
    from: Pick<Line, 'unitPrice' | 'discount' | 'autoPrice' | 'saved'>;
    unitPrice: string;
    discount: string;
    rate: string | undefined;
    of: object;
  };
}

/** The same money written in the other mode: with the tax put inside, or taken out of it. */
function converted(v: string, gross: boolean, rate: string) {
  if (!PRICE.test(v)) return v;
  const factor = add('1', div(rate, '100', 5));
  return qtyText(gross ? round(mul(v, factor), 6) : div(v, factor, 6));
}

let nextKey = 1;
const blank = (): Line => ({
  key: nextKey++,
  itemId: '',
  description: '',
  qty: '1',
  unitPrice: '',
  discount: '',
  gross: false,
  taxCodeId: '',
  lotCode: '',
  unit: '',
  factor: '',
});

const lineOk = (l: Line) =>
  Boolean(l.itemId && l.taxCodeId) &&
  QTY.test(l.qty) &&
  PRICE.test(l.unitPrice) &&
  (!l.discount || PRICE.test(l.discount));

/** The server takes a base quantity of at most four decimals, and never rounds it. */
const exactInBase = (l: Line) =>
  !l.factor || compare(round(mul(l.qty, l.factor), 4), mul(l.qty, l.factor)) === 0;

const unitKey = (unit: string, factor: string) => (unit ? `${factor}|${unit}` : '');

const PRICE_ERROR: Record<string, string> = {
  QTY_INVALID: 'الكمية يجب أن تكون أكبر من صفر.',
  DISCOUNT_TOO_LARGE: 'الخصم أكبر من قيمة السطر.',
  ZERO_VALUE: 'لا يمكن حفظ مستند قيمته صفر.',
};

/** New and draft editing for invoices, quotes and sales orders: the three share one body. */
export function DocEditor({
  kind,
  editId,
  leadId = null,
  newProjectId = null,
  correctsId = null,
  newCustomerId = '',
}: {
  kind: DocKind;
  editId: string | null;
  /** The CRM opportunity a new quote is for: its customer is the quote's. */
  leadId?: string | null;
  /** ?project= on a new document. */
  newProjectId?: string | null;
  /** The posted invoice a new debit note adds to. */
  correctsId?: string | null;
  /** ?customer= on a new document, already checked to be an id. */
  newCustomerId?: string;
}) {
  const { access } = useSession();
  const router = useRouter();
  const { currency, money } = useMoney();
  const meta = DOC_KIND[kind];
  const customers = useSearchList<Customer>(CUSTOMERS);
  const searchCustomers = customers.search;
  const items = useSearchList<Item>(ITEMS);
  const [warehouses, setWarehouses] = useState<Warehouse[] | null>(null);
  const [taxes, setTaxes] = useState<TaxCode[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [ready, setReady] = useState(!editId && !leadId && !correctsId);
  /** A debit note, new or saved: the invoice it adds to. */
  const [corrects, setCorrects] = useState<{ id: string; number: string } | null>(null);
  const [reason, setReason] = useState('');
  const [fromLead, setFromLead] = useState(false);
  const [addingCustomer, setAddingCustomer] = useState(false);
  const [customerId, setCustomerId] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [date, setDate] = useState(today());
  const [validUntil, setValidUntil] = useState('');
  const [memo, setMemo] = useState('');
  /** Invoices only. Null: never had one and none was picked. */
  const [salespersonId, setSalesperson] = useState<string | null>(null);
  const [salespeople, setSalespeople] = useState<{ id: string; name: string; isActive: boolean }[]>(
    [],
  );
  useEffect(() => {
    if (kind !== 'invoice') return;
    // None on a server that has not been redeployed: the field stays hidden.
    api<{ id: string; name: string; isActive: boolean }[]>('/v1/sales/salespeople')
      .then(setSalespeople)
      .catch(() => undefined);
  }, [kind]);
  /** Null: never had one and none was picked, so nothing is said about it. */
  const [projectId, setProjectId] = useState<string | null>(newProjectId);
  const [project, setProject] = useState<ProjectRef | null>(null);
  const [lines, setLines] = useState<Line[]>(() => [blank()]);
  // The currency of the saved draft, and the one picked; empty for the company's own.
  const [was, setWas] = useState('');
  const [savedRate, setSavedRate] = useState<string | null>(null);
  const [foreign, setForeign] = useState('');
  const [switched, setSwitched] = useState(false);
  const [unpacked, setUnpacked] = useState(false);
  /** Null until typed: the last recorded rate is shown, and follows the date. */
  const [typedRate, setTypedRate] = useState<string | null>(null);
  const [recorded, setRecorded] = useState<{
    of: string;
    rate: string | null;
    rateDate: string | null;
  } | null>(null);
  const asked = foreign ? `${foreign}|${date}` : '';
  useEffect(() => {
    if (!asked) return;
    let stop = false;
    const [code, day] = asked.split('|');
    const params = new URLSearchParams({ currency: code!, ...(day ? { date: day } : {}) });
    api<{ rate: string | null; rateDate: string | null }>(
      `/v1/accounting/fx-rates/latest?${params}`,
    ).then(
      (r) => !stop && setRecorded({ of: asked, rate: r.rate, rateDate: r.rateDate }),
      // No prefill and no comparison: the rate is typed by hand.
      () => undefined,
    );
    return () => {
      stop = true;
    };
  }, [asked]);
  const latest = recorded?.of === asked ? recorded : null;
  const rate = typedRate ?? latest?.rate ?? '';
  const fxRate = rate.trim();
  const rateOk = isRate(fxRate);
  const doubt = foreign && rateOk && latest?.rate ? rateDoubt(fxRate, latest.rate) : null;
  /** What prices are typed in. */
  const docCurrency = foreign || currency;
  const docMoney = (v: string) => (foreign ? foreignMoney(v, foreign) : money(v));
  const { busy, error, run } = useAction();
  /** The customer's own prices, and whose they are: saving waits until they are here. */
  const [special, setSpecial] = useState<{ customerId: string; prices: Map<string, ListPrice> }>({
    customerId: '',
    prices: new Map(),
  });
  const [pricesFailed, setPricesFailed] = useState(false);
  /** The saved draft's customer: its prices were theirs. */
  const [savedCustomer, setSavedCustomer] = useState('');

  useEffect(() => {
    setPricesFailed(false);
    if (!customerId) return;
    let stop = false;
    api<ListPrice[]>(`${PRICE_LISTS}/for-customer/${customerId}`)
      .then((rows) => new Map((Array.isArray(rows) ? rows : []).map((r) => [r.itemId, r])))
      .catch((err: unknown) => {
        // A server without price lists yet answers 404: nothing to warn about.
        if (!stop && !(err instanceof ApiError && err.status === 404)) setPricesFailed(true);
        return new Map<string, ListPrice>();
      })
      .then((prices) => !stop && setSpecial({ customerId, prices }));
    return () => {
      stop = true;
    };
  }, [customerId]);

  useEffect(() => {
    let stop = false;
    (async () => {
      try {
        const [w, t, doc, lead, original] = await Promise.all([
          api<Warehouse[]>('/v1/inventory/warehouses'),
          api<TaxCode[]>('/v1/sales/tax-codes'),
          editId ? api<Invoice | Order>(`${meta.api}/${editId}`) : null,
          leadId ? api<LeadDetail>(`${LEADS}/${leadId}`) : null,
          correctsId ? api<Invoice>(`${meta.api}/${correctsId}`) : null,
        ]);
        if (stop) return;
        const active = w.filter((x) => x.isActive);
        setWarehouses(active);
        setTaxes(t);
        if (doc) {
          setCustomerId(doc.customerId);
          setSavedCustomer(doc.customerId);
          setWarehouseId(doc.warehouseId);
          setDate(doc.date);
          setValidUntil(('validUntil' in doc && doc.validUntil) || '');
          setMemo(doc.memo ?? '');
          if ('salespersonId' in doc && doc.salespersonId) setSalesperson(doc.salespersonId);
          setProjectId(doc.projectId ?? '');
          setProject(doc.project ?? null);
          if ('correctsInvoiceId' in doc && doc.correctsInvoiceId) {
            setCorrects({ id: doc.correctsInvoiceId, number: doc.correctsNumber ?? '' });
            setReason(doc.correctionReason ?? '');
          }
          // A foreign draft is edited in its own prices, not their converted values.
          const fx = (kind === 'invoice' && doc.currency) || '';
          setWas(fx);
          setForeign(fx);
          setSavedRate(fx ? (doc.fxRate ?? null) : null);
          setTypedRate(fx ? (doc.fxRate ?? null) : null);
          setLines(
            doc.lines.map((l) => {
              // A line typed with the tax inside is edited as it was typed.
              const gross = l.grossUnitPrice != null;
              const unitPrice = l.grossUnitPrice ?? l.pack?.unitPrice ?? l.unitPrice;
              const discount =
                (gross ? l.grossDiscount : (fx && l.fxDiscount) || l.discount) ?? '0';
              return {
                key: nextKey++,
                itemId: l.itemId,
                description: l.description ?? '',
                qty: qtyText(l.pack?.qty ?? l.qty),
                unitPrice: (fx ? l.fxUnitPrice : unitPrice) ?? l.unitPrice,
                unit: l.pack?.unit ?? '',
                factor: l.pack?.factor ?? '',
                discount: isZero(discount) ? '' : discount,
                gross,
                taxCodeId: l.taxCodeId,
                lotCode: l.lotCode ?? '',
                saved: fx ? undefined : { unitPrice, factor: l.pack?.factor ?? '' },
              };
            }),
          );
          setReady(true);
          setFromLead(Boolean('leadId' in doc && doc.leadId));
        } else if (active.length === 1) {
          setWarehouseId(active[0]!.id);
        }
        if (original) {
          setCorrects({ id: original.id, number: original.number ?? '' });
          setCustomerId(original.customerId);
          setWarehouseId(original.warehouseId);
          setProjectId(original.projectId ?? null);
          setProject(original.project ?? null);
          setReady(true);
        }
        if (lead) {
          // The list holds the first 200 only: make sure this one is in it.
          if (lead.customer) await searchCustomers(lead.customer.code);
          if (stop) return;
          setCustomerId(lead.customerId ?? '');
          setFromLead(true);
          setReady(true);
        }
      } catch (err) {
        if (!stop) setLoadError(salesMessage(err));
      }
    })();
    return () => {
      stop = true;
    };
  }, [editId, leadId, correctsId, meta.api, searchCustomers, kind]);

  // As if picked in the list. An id that is nobody's, or a stopped customer's, is ignored.
  useEffect(() => {
    if (!newCustomerId) return;
    let stop = false;
    findCustomer(newCustomerId)
      .then(async (c) => {
        if (stop || !c?.isActive) return;
        await searchCustomers(c.code);
        if (!stop) setCustomerId((picked) => picked || c.id);
      })
      .catch(() => undefined);
    return () => {
      stop = true;
    };
  }, [newCustomerId, searchCustomers]);

  const rateOf = (id: string) => taxes?.find((t) => t.id === id)?.rate;
  const update = (key: number, patch: Partial<Line>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const pricesReady = !customerId || special.customerId === customerId;
  /** The customer's price in the document's currency; none until a foreign one has its rate. */
  const priceOf = (itemId: string): { price: string; gross: boolean } | undefined => {
    const listed = special.customerId === customerId ? special.prices.get(itemId) : undefined;
    const item = items.byId.get(itemId);
    // A foreign invoice is priced before tax only.
    const shelf = foreign ? null : listed ? listed.unitPriceGross : item?.salePriceGross;
    if (shelf != null) return { price: shelf, gross: true };
    const sale = item?.salePrice;
    const price = listed?.unitPrice ?? (sale != null ? String(sale) : undefined);
    if (price === undefined) return undefined;
    if (!foreign) return { price, gross: false };
    // Prices are kept in the company's currency.
    return rateOk ? { price: qtyText(round(div(price, fxRate, 10), 4)), gross: false } : undefined;
  };
  /** The same price for a pack of `factor` base units; empty when there is none. */
  const priceIn = (itemId: string, factor: string) => {
    const found = priceOf(itemId);
    if (!found) return { unitPrice: '', gross: false };
    const unitPrice = factor ? qtyText(round(mul(found.price, factor), 6)) : found.price;
    return { unitPrice, gross: found.gross };
  };
  /** The discount of a line whose price is changing mode, so that it takes off the same. */
  const discountIn = (l: Line, gross: boolean, taxCodeId = l.taxCodeId) => {
    const rate = rateOf(taxCodeId);
    return gross === l.gross || !l.discount || rate === undefined
      ? {}
      : { discount: converted(l.discount, gross, rate) };
  };
  const repricedFor = useRef('');
  useEffect(() => {
    if (customerId && special.customerId !== customerId) return;
    // Typed figures are not converted between currencies, so neither is a discount.
    const sameMoney = repricedFor.current === foreign;
    repricedFor.current = foreign;
    setLines((ls) =>
      ls.map((l) => {
        if (!l.autoPrice) return l;
        // No price for this customer: empty, never the last customer's.
        const next = priceIn(l.itemId, l.factor);
        return next.unitPrice === l.unitPrice && next.gross === l.gross
          ? l
          : { ...l, ...next, ...(sameMoney ? discountIn(l, next.gross) : {}) };
      }),
    );
    // Only new prices, another currency or another rate reprice; priceIn changes every render.
  }, [special, foreign, fxRate]);

  /** Switching keeps what the customer pays: the typed price and discount are converted. */
  function switchMode(l: Line, gross: boolean) {
    const rate = rateOf(l.taxCodeId);
    const s = l.switched;
    if (
      s &&
      s.of === special &&
      s.rate === rate &&
      s.unitPrice === l.unitPrice &&
      s.discount === l.discount
    ) {
      update(l.key, { ...s.from, gross, switched: undefined });
      return;
    }
    const unitPrice = converted(l.unitPrice, gross, rate ?? '0');
    const discount = converted(l.discount, gross, rate ?? '0');
    update(l.key, {
      gross,
      unitPrice,
      discount,
      // The mode was chosen by hand: nothing reprices the line behind the user's back.
      autoPrice: false,
      saved: (l.autoPrice || l.saved) && unitPrice ? { unitPrice, factor: l.factor } : undefined,
      switched: {
        from: {
          unitPrice: l.unitPrice,
          discount: l.discount,
          autoPrice: l.autoPrice,
          saved: l.saved,
        },
        unitPrice,
        discount,
        rate,
        of: special,
      },
    });
  }

  /** A packed quantity in the base unit; empty when it cannot be written in four places. */
  const qtyInBase = (l: Line) => {
    try {
      return exactInBase(l) ? qtyText(mul(l.qty, l.factor)) : '';
    } catch {
      return '';
    }
  };

  function pickCurrency(code: string) {
    setForeign(code);
    // Figures typed in one currency are not converted to another: say so. Filled ones are.
    setSwitched(lines.some((l) => (!l.autoPrice && l.unitPrice !== '') || l.discount !== ''));
    if (code && lines.some((l) => l.unit)) setUnpacked(true);
    setTypedRate(code && code === was ? savedRate : null);
    setLines((ls) =>
      ls.map((l) => ({
        ...l,
        saved: undefined,
        switched: undefined,
        ...(code ? { gross: false } : {}),
        // A foreign invoice is written in the base unit: a price per carton means nothing there.
        ...(code && l.unit
          ? { unit: '', factor: '', qty: qtyInBase(l), unitPrice: l.autoPrice ? l.unitPrice : '' }
          : {}),
      })),
    );
  }

  function pickItem(key: number, itemId: string) {
    const item = items.byId.get(itemId);
    const line = lines.find((l) => l.key === key)!;
    const taxCodeId =
      item?.saleTaxCodeId && rateOf(item.saleTaxCodeId) !== undefined
        ? item.saleTaxCodeId
        : line.taxCodeId;
    const next = priceIn(itemId, '');
    update(key, {
      itemId,
      unit: '',
      factor: '',
      taxCodeId,
      // Picking an item starts its price over, also when there is none to fill.
      ...(itemId ? { ...next, ...discountIn(line, next.gross, taxCodeId), autoPrice: true } : {}),
    });
  }

  /** A filled or saved price follows the unit; one typed now stays as typed. */
  function pickUnit(l: Line, key: string) {
    const cut = key.indexOf('|');
    const unit = cut < 0 ? '' : key.slice(cut + 1);
    const factor = cut < 0 ? '' : key.slice(0, cut);
    const next = l.autoPrice ? priceIn(l.itemId, factor) : null;
    update(l.key, {
      unit,
      factor,
      ...(next
        ? { ...next, ...discountIn(l, next.gross) }
        : // From the saved price: converting a rounded one again would drift.
          l.saved
          ? {
              unitPrice: qtyText(
                div(mul(l.saved.unitPrice, factor || '1'), l.saved.factor || '1', 6),
              ),
            }
          : {}),
    });
  }

  // The same arithmetic as the server, so what is shown is what gets saved.
  let priced: PricedSale | null = null;
  let priceError = '';
  const complete = lines.every((l) => lineOk(l) && rateOf(l.taxCodeId) !== undefined);
  if (complete && !lines.every(exactInBase)) {
    priceError = tr(SALES_ERRORS.UNIT_QTY_INEXACT!);
  } else if (complete) {
    try {
      priced = priceSale(
        lines.map((l) => ({
          itemId: l.itemId,
          qty: l.qty,
          unitPrice: l.unitPrice,
          discount: l.discount || undefined,
          taxCodeId: l.taxCodeId,
          taxRate: rateOf(l.taxCodeId)!,
          ...(l.gross ? { priceIncludesTax: true as const } : {}),
        })),
        docCurrency,
      );
    } catch (e) {
      priceError =
        e instanceof SaleError
          ? PRICE_ERROR[e.code]
            ? tr(PRICE_ERROR[e.code]!)
            : ''
          : salesMessage(e);
    }
  }
  const badDate = kind !== 'invoice' && validUntil !== '' && validUntil < date;
  // Only a filled price can still change under the user.
  const settled = pricesReady || !lines.some((l) => l.autoPrice);
  const [offers, setOffers] = useState<OfferRow[]>([]);
  useEffect(() => {
    let stop = false;
    api<OfferRow[]>('/v1/sales/offers')
      .then((rows) => {
        if (!stop) setOffers(Array.isArray(rows) ? rows : []);
      })
      // Without the list there is nothing to offer; the document saves as before.
      .catch(() => undefined);
    return () => {
      stop = true;
    };
  }, []);
  const running = activeOffers(offers, date);
  // Offers are on base units in the company's money, the way the price of one is.
  const plain = lines.map(
    (l) => !foreign && lineOk(l) && (!l.factor || compare(l.factor, '1') === 0),
  );
  const due = offerDiscounts(
    lines.map((l, i) => ({
      itemId: plain[i] ? l.itemId : `skip-${l.key}`,
      qty: plain[i] ? l.qty : '0',
      unitPrice: plain[i] ? l.unitPrice : '0',
    })),
    running,
    docCurrency,
  );
  // A discount typed by hand is left alone unless the offer is better.
  const offered = lines.map((l, i) => {
    const off = due[i]!;
    if (!plain[i]) return l.fromOffer ? '' : null;
    if (l.fromOffer) return compare(off, l.discount || '0') === 0 ? null : off;
    return compare(off, l.discount || '0') > 0 ? off : null;
  });
  const stale = lines.some((l, i) => l.fromOffer && offered[i] !== null);
  useEffect(() => {
    // Only what an offer filled follows the line.
    if (stale) applyOffers(true);
  });
  function applyOffers(onlyFilled = false) {
    if (!settled) return;
    setLines((ls) =>
      ls.map((l, i) => {
        const off = offered[i];
        if (off === null || off === undefined || (onlyFilled && !l.fromOffer)) return l;
        const none = off === '' || compare(off, '0') === 0;
        return { ...l, discount: none ? '' : off, fromOffer: !none };
      }),
    );
  }
  const [wholeDiscount, setWholeDiscount] = useState('');
  const spread = wholeDiscount ? spreadDiscount(lines, wholeDiscount, docCurrency) : null;
  function applyDiscount() {
    // Prices still on their way would change under a fixed discount.
    if (!spread || !settled) return;
    setLines((ls) =>
      ls.map((l, i) => ({ ...l, discount: spread[i] ?? l.discount, fromOffer: false })),
    );
    setWholeDiscount('');
  }
  // Converted line by line, as the server does.
  const inBase = (pick: (l: PricedSale['lines'][number]) => string) =>
    add('0', ...(priced?.lines ?? []).map((l) => toBase(pick(l), fxRate, currency)));
  const equivalent =
    foreign && rateOk && priced ? { net: inBase((l) => l.net), tax: inBase((l) => l.tax) } : null;
  const valid =
    Boolean(customerId && warehouseId && date && priced) &&
    (!foreign || rateOk) &&
    !badDate &&
    settled &&
    // A discount typed and not yet shared out would be lost on save.
    !wholeDiscount &&
    (!corrects || Boolean(reason.trim()));

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    const body = {
      ...(leadId ? { leadId } : {}),
      // Only when it is made: a saved debit note keeps its invoice and reason.
      ...(correctsId && !editId
        ? { correction: { invoiceId: correctsId, reason: reason.trim() } }
        : {}),
      // Without the right to pick, the server keeps the link it has.
      ...(canPickProject(access) && projectId !== null ? { projectId: projectId || null } : {}),
      customerId,
      warehouseId,
      // Null turns a saved foreign draft back into one in the company's currency.
      ...(foreign ? { currency: foreign, fxRate } : was ? { currency: null } : {}),
      date,
      ...(kind !== 'invoice' && validUntil ? { validUntil } : {}),
      ...(memo.trim() ? { memo: memo.trim() } : {}),
      ...(kind === 'invoice' && salespersonId !== null
        ? { salespersonId: salespersonId || null }
        : {}),
      lines: lines.map((l) => ({
        itemId: l.itemId,
        ...(l.description.trim() ? { description: l.description.trim() } : {}),
        ...(l.unit
          ? { pack: { unit: l.unit, factor: l.factor, qty: l.qty, unitPrice: l.unitPrice } }
          : { qty: l.qty, unitPrice: l.unitPrice }),
        ...(l.discount && compare(l.discount, '0') > 0 ? { discount: l.discount } : {}),
        ...(l.gross ? { priceIncludesTax: true } : {}),
        taxCodeId: l.taxCodeId,
        ...(l.lotCode.trim() ? { lotCode: l.lotCode.trim() } : {}),
      })),
    };
    void run(async () => {
      const r = await api<{ id: string }>(editId ? `${meta.api}/${editId}` : meta.api, {
        method: editId ? 'PUT' : 'POST',
        body,
      });
      router.push(meta.page(r.id));
    });
  }

  const failed = loadError ?? customers.error ?? items.error;
  if (!ready || !warehouses || !taxes || !customers.ready || !items.ready) {
    return failed ? <Alert tone="bad" title={failed} /> : <Loading />;
  }
  const newTitle = correctsId
    ? tr('إشعار مدين جديد')
    : kind === 'invoice'
      ? tr('فاتورة مبيعات جديدة')
      : tr('{one} جديد', { one: tr(meta.one) });

  return (
    <form onSubmit={submit}>
      <div className="t-ph">
        <h1>
          {editId
            ? tr('تعديل مسودة {value}', { value: corrects ? tr('إشعار مدين') : tr(meta.one) })
            : newTitle}
        </h1>
      </div>
      <Messages error={error ?? failed} />
      {savedCustomer && customerId && customerId !== savedCustomer ? (
        <Alert tone="warn" title={tr('غيّرت العميل: الأسعار المحفوظة لا تتغير، راجع سعر كل سطر.')} />
      ) : null}
      {corrects ? (
        <Alert
          tone="warn"
          title={tr('إشعار مدين على الفاتورة {number}', { number: corrects.number })}
        >
          {tr('يزيد المستحق على العميل ولا يصرف مخزونًا، فأصنافه خدمات ورسوم فقط (مثل «فرق سعر»).')}
          {editId ? tr(' السبب: {reason}', { reason }) : ''}
        </Alert>
      ) : null}
      {switched ? (
        <Alert
          tone="warn"
          title={tr('غيّرت عملة الفاتورة: الأسعار والخصومات المكتوبة لم تُحوَّل، راجعها قبل الحفظ.')}
        />
      ) : null}
      {unpacked ? (
        <Alert
          tone="warn"
          title={tr(
            'الفاتورة بعملة أجنبية تُكتب بالوحدة الأساسية: الكميات المعبأة حُوّلت، راجعها قبل الحفظ.',
          )}
        />
      ) : null}
      {pricesFailed ? (
        <Alert
          tone="warn"
          title={tr('تعذر تحميل قائمة أسعار العميل، فالأسعار المعبأة هي الأساسية.')}
        />
      ) : null}
      {warehouses.length === 0 ? (
        <Alert tone="warn" title={tr('أضف مستودعًا نشطًا أولًا.')}>
          {/* Some lines of business have no warehouses in their menu. */}
          {can(access, 'inventory.warehouses.view') ? (
            <Link href="/inventory/warehouses">{tr('المستودعات')}</Link>
          ) : null}
        </Alert>
      ) : null}
      {!taxes.some((t) => t.isActive) ? (
        <Alert tone="warn" title={tr('أضف رمز ضريبة نشطًا من إعدادات المبيعات أولًا.')} />
      ) : null}
      <section className="t-panel">
        <div className="t-panel-b" style={fieldGrid}>
          {correctsId ? (
            <Field
              label={tr('سبب الإشعار')}
              value={reason}
              required
              maxLength={500}
              onChange={(e) => setReason(e.target.value)}
            />
          ) : null}
          {fromLead || corrects ? null : (
            <Field
              label={tr('بحث عن عميل')}
              placeholder={tr('الرمز أو الاسم أو الجوال')}
              maxLength={100}
              onChange={(e) => void customers.search(e.target.value)}
            />
          )}
          <SelectField
            label={tr('العميل')}
            value={customerId}
            required
            disabled={fromLead || Boolean(corrects)}
            onChange={(e) => setCustomerId(e.target.value)}
          >
            <option value="">{tr('اختر العميل')}</option>
            {customerId && !customers.byId.has(customerId) ? (
              <option value={customerId}>{tr('العميل المحدد')}</option>
            ) : null}
            {customers.rows
              .filter((c) => c.isActive || c.id === customerId)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {customerLabel(c)}
                </option>
              ))}
          </SelectField>
          {fromLead || corrects || !canCompany(access, 'sales.customers.manage') ? null : (
            <div style={addingCustomer ? { gridColumn: '1 / -1' } : undefined}>
              {addingCustomer ? (
                <QuickCustomer
                  onCreated={async (c) => {
                    // The list must hold it before it can be picked.
                    await customers.search(c.code);
                    setCustomerId(c.id);
                    setAddingCustomer(false);
                  }}
                  onCancel={() => setAddingCustomer(false)}
                />
              ) : (
                <button
                  type="button"
                  className="t-btn t-btn-ghost"
                  onClick={() => setAddingCustomer(true)}
                >
                  {tr('عميل جديد')}
                </button>
              )}
            </div>
          )}
          <SelectField
            label={tr('المستودع')}
            value={warehouseId}
            required
            onChange={(e) => setWarehouseId(e.target.value)}
          >
            <option value="">{tr('اختر المستودع')}</option>
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.code} {w.nameAr}
              </option>
            ))}
          </SelectField>
          <ProjectSelect
            value={projectId ?? ''}
            current={project}
            onChange={setProjectId}
            sales={{ customerId, onCustomer: setCustomerId }}
          />
          <Field
            label={tr('التاريخ')}
            type="date"
            value={date}
            required
            onChange={(e) => setDate(e.target.value)}
          />
          {kind === 'invoice' && !corrects && !correctsId ? (
            <SelectField
              label={tr('عملة الفاتورة')}
              value={foreign}
              onChange={(e) => pickCurrency(e.target.value)}
            >
              <option value="">
                {currency} {tr('(عملة الشركة)')}
              </option>
              {Object.keys(CURRENCY_DECIMALS)
                .filter((c) => c !== currency)
                .map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
            </SelectField>
          ) : null}
          {foreign ? (
            <Field
              label={tr('سعر الصرف')}
              inputMode="decimal"
              dir="ltr"
              hint={
                latest?.rate
                  ? tr('كم يساوي 1 {foreign} بعملة {currency}. آخر سعر مسجل {rate} بتاريخ {date}', {
                      foreign,
                      currency,
                      rate: latest.rate,
                      date: formatDate(latest.rateDate!),
                    })
                  : tr('كم يساوي 1 {foreign} بعملة {currency}', { foreign, currency })
              }
              error={fxRate && !rateOk ? tr('سعر غير صحيح') : null}
              value={rate}
              onChange={(e) => setTypedRate(latin(e.target.value))}
            />
          ) : null}
          {kind !== 'invoice' ? (
            <Field
              label={tr('صالح حتى')}
              type="date"
              value={validUntil}
              error={badDate ? tr('قبل تاريخ المستند') : null}
              onChange={(e) => setValidUntil(e.target.value)}
            />
          ) : null}
          {kind === 'invoice' && salespeople.length ? (
            <SelectField
              label={tr('مندوب المبيعات')}
              value={salespersonId ?? ''}
              onChange={(e) => setSalesperson(e.target.value)}
            >
              <option value="">{tr('بدون')}</option>
              {salespeople
                .filter((p) => p.isActive || p.id === salespersonId)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </SelectField>
          ) : null}
          <Field
            label={tr('ملاحظات')}
            value={memo}
            maxLength={500}
            onChange={(e) => setMemo(e.target.value)}
          />
          <Field
            label={tr('بحث عن صنف')}
            placeholder={tr('الرمز أو الاسم أو الباركود')}
            maxLength={100}
            onChange={(e) => void items.search(e.target.value)}
          />
        </div>
        {doubt ? (
          <div className="t-panel-b">
            <Alert
              tone="warn"
              title={
                doubt === 'inverted'
                  ? tr(
                      'يبدو أن السعر معكوس: المطلوب كم يساوي 1 {foreign} بعملة {currency}، وآخر سعر مسجل {rate}.',
                      { foreign, currency, rate: latest!.rate ?? '' },
                    )
                  : tr('السعر بعيد عن آخر سعر مسجل ({rate}). راجعه قبل الحفظ.', {
                      rate: latest!.rate ?? '',
                    })
              }
            />
          </div>
        ) : null}
        <div className="t-tablewrap">
          <table className="t-table t-edit-lines">
            <thead>
              <tr>
                <th style={{ minWidth: 220 }}>{tr('الصنف')}</th>
                <th style={{ minWidth: 90 }}>{tr('الكمية')}</th>
                <th style={{ minWidth: 110 }}>{tr('سعر الوحدة')}</th>
                <th style={{ minWidth: 90 }}>{tr('خصم')}</th>
                <th style={{ minWidth: 130 }}>{tr('الضريبة')}</th>
                <th style={{ minWidth: 120 }}>{tr('تشغيلة / مسلسل')}</th>
                <th style={{ minWidth: 160 }}>{tr('الوصف')}</th>
                <th className="n">{tr('الصافي')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => {
                const n = i + 1;
                const num = (field: 'qty' | 'unitPrice' | 'discount', label: string) => (
                  <input
                    className="t-input t-num"
                    inputMode="decimal"
                    dir="ltr"
                    aria-label={tr('{label}، السطر {n}', { label, n })}
                    value={l[field]}
                    aria-invalid={
                      l[field] && !(field === 'qty' ? QTY : PRICE).test(l[field]) ? true : undefined
                    }
                    onChange={(e) =>
                      update(l.key, {
                        [field]: latin(e.target.value),
                        ...(field === 'unitPrice' ? { autoPrice: false, saved: undefined } : {}),
                        ...(field === 'discount' ? { fromOffer: false } : {}),
                      })
                    }
                  />
                );
                const item = items.byId.get(l.itemId);
                const units =
                  item && item.tracking !== 'serial' && !foreign ? (item.units ?? []) : [];
                const options = units.map((u) => unitKey(u.unit, u.factor));
                const chosen = unitKey(l.unit, l.factor);
                return (
                  <tr key={l.key}>
                    <td className="c-wide">
                      <select
                        className="t-select"
                        aria-label={tr('الصنف، السطر {n}', { n })}
                        value={l.itemId}
                        onChange={(e) => pickItem(l.key, e.target.value)}
                      >
                        <option value="">{tr('اختر صنفًا')}</option>
                        {items.rows
                          .filter(
                            (x) =>
                              (x.isActive && (!corrects || x.isStocked === false)) ||
                              x.id === l.itemId,
                          )
                          .map((x) => (
                            <option key={x.id} value={x.id}>
                              {itemLabel(x)}
                            </option>
                          ))}
                      </select>
                    </td>
                    <td data-label={tr('الكمية')}>
                      {units.length || l.unit ? (
                        <div className="t-row">
                          {num('qty', tr('الكمية'))}
                          <select
                            className="t-select"
                            aria-label={tr('الوحدة، السطر {n}', { n })}
                            value={chosen}
                            onChange={(e) => pickUnit(l, e.target.value)}
                          >
                            <option value="">{item?.baseUnit ?? tr('الوحدة الأساسية')}</option>
                            {/* A saved line keeps its factor, also after the item's changed. */}
                            {chosen && !options.includes(chosen) ? (
                              <option value={chosen}>
                                {l.unit} ({l.factor})
                              </option>
                            ) : null}
                            {units.map((u) => (
                              <option key={u.unit} value={unitKey(u.unit, u.factor)}>
                                {u.unit} ({u.factor})
                              </option>
                            ))}
                          </select>
                        </div>
                      ) : (
                        num('qty', tr('الكمية'))
                      )}
                    </td>
                    <td data-label={tr('سعر الوحدة')}>
                      {num('unitPrice', tr('سعر الوحدة'))}
                      {foreign ? null : (
                        <label className="t-check">
                          <input
                            type="checkbox"
                            aria-label={tr('السعر شامل الضريبة، السطر {n}', { n })}
                            checked={l.gross}
                            // Typed figures cannot be converted before the tax is known.
                            disabled={
                              rateOf(l.taxCodeId) === undefined &&
                              Boolean(l.unitPrice || l.discount)
                            }
                            onChange={(e) => switchMode(l, e.target.checked)}
                          />
                          <span>{tr('شامل الضريبة')}</span>
                        </label>
                      )}
                    </td>
                    <td data-label={tr('خصم')}>{num('discount', tr('خصم'))}</td>
                    <td data-label={tr('الضريبة')}>
                      <select
                        className="t-select"
                        aria-label={tr('الضريبة، السطر {n}', { n })}
                        value={l.taxCodeId}
                        onChange={(e) => update(l.key, { taxCodeId: e.target.value })}
                      >
                        <option value="">{tr('اختر')}</option>
                        {taxes
                          .filter((t) => t.isActive || t.id === l.taxCodeId)
                          .map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.nameAr} ({t.rate}%)
                            </option>
                          ))}
                      </select>
                    </td>
                    <td data-label={tr('تشغيلة / مسلسل')}>
                      <input
                        className="t-input"
                        dir="ltr"
                        maxLength={80}
                        aria-label={tr('تشغيلة، السطر {n}', { n })}
                        value={l.lotCode}
                        placeholder={item && item.tracking !== 'none' ? tr('مطلوب') : ''}
                        onChange={(e) => update(l.key, { lotCode: e.target.value })}
                      />
                    </td>
                    <td data-label={tr('الوصف')}>
                      <input
                        className="t-input"
                        maxLength={500}
                        aria-label={tr('الوصف، السطر {n}', { n })}
                        value={l.description}
                        onChange={(e) => update(l.key, { description: e.target.value })}
                      />
                    </td>
                    <td className="n t-num" data-label={tr('الصافي')}>
                      {priced ? docMoney(priced.lines[i]!.net) : ''}
                      {priced && l.gross ? (
                        <span className="t-sub">
                          {tr('شامل الضريبة')}{' '}
                          {docMoney(add(priced.lines[i]!.net, priced.lines[i]!.tax))}
                        </span>
                      ) : null}
                    </td>
                    <td>
                      {lines.length > 1 ? (
                        <button
                          type="button"
                          className="t-btn t-btn-icon t-btn-ghost"
                          aria-label={tr('حذف السطر {n}', { n })}
                          onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
                        >
                          ×
                        </button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="t-panel-b t-row">
          <button
            type="button"
            className="t-btn t-btn-ghost t-btn-sm"
            disabled={lines.length >= 500}
            onClick={() => setLines((ls) => [...ls, blank()])}
          >
            {tr('إضافة سطر')}
          </button>
          <label className="t-row">
            <span className="t-muted">{tr('خصم على المستند كله')}</span>
            <input
              className="t-input t-num"
              style={{ width: 120 }}
              dir="ltr"
              inputMode="decimal"
              placeholder={tr('50 أو 10%')}
              value={wholeDiscount}
              aria-invalid={wholeDiscount && !spread ? true : undefined}
              onChange={(e) => setWholeDiscount(latin(e.target.value))}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                applyDiscount();
              }}
            />
          </label>
          <button
            type="button"
            className="t-btn t-btn-ghost t-btn-sm"
            disabled={!spread || !settled}
            onClick={applyDiscount}
          >
            {tr('وزّع على السطور')}
          </button>
          {offered.some((o, i) => o && !lines[i]!.fromOffer) ? (
            <button
              type="button"
              className="t-btn t-btn-sm"
              disabled={!settled}
              onClick={() => applyOffers()}
            >
              {tr('طبّق العروض')}
            </button>
          ) : null}
          <div className="t-push" role="status" aria-label={tr('الإجماليات')}>
            {priced ? (
              <span className="t-num">
                {tr('الصافي')} {docMoney(priced.net)} {tr('· الضريبة')} {docMoney(priced.tax)} ·{' '}
                <b>
                  {tr('الإجمالي')} {docMoney(add(priced.net, priced.tax))} {docCurrency}
                </b>
              </span>
            ) : (
              <span className="t-muted">{priceError || tr('أكمل السطور لحساب الإجمالي')}</span>
            )}
          </div>
        </div>
        {equivalent ? (
          <p className="t-panel-b t-muted">
            {tr('بعملة الشركة (')}
            {currency}
            {tr('): الصافي')} <span className="t-num">{money(equivalent.net)}</span>{' '}
            {tr('· الضريبة')} <span className="t-num">{money(equivalent.tax)}</span>{' '}
            {tr('· الإجمالي')} <b className="t-num">{money(add(equivalent.net, equivalent.tax))}</b>
          </p>
        ) : null}
        <div className="t-panel-f">
          <button type="submit" className="t-btn t-btn-primary" disabled={busy || !valid}>
            {tr('حفظ كمسودة')}
          </button>
          <Link
            href={
              leadId
                ? `/crm/${leadId}`
                : editId
                  ? meta.page(editId)
                  : kind === 'invoice'
                    ? '/sales/invoices'
                    : '/sales/orders'
            }
            className="t-btn t-btn-ghost"
          >
            {tr('إلغاء')}
          </Link>
        </div>
      </section>
    </form>
  );
}
