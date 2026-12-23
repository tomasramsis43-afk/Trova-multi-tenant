// Paying restaurant orders at the till: the cart and the order lines a sale names must agree.
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Cashier } from '../components/pos/cashier';
import { PosApp } from '../components/pos/pos-app';
import { ApiError } from '../lib/api';
import type { CatalogItem } from '../lib/pos/cart';
import { generateDeviceKeys } from '../lib/pos/device';
import {
  agrees,
  itemUnits,
  lessTaken,
  orderCart,
  orderTitle,
  unsettledLinks,
  type TillOrder,
} from '../lib/pos/orders';
import { hashPin } from '../lib/pos/pin';
import type { Call } from '../lib/pos/shift';
import { openPosStore, type StoredSale } from '../lib/pos/store';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const item = (n: number, nameAr: string, unitPrice: string): CatalogItem => ({
  id: uuid(n),
  sku: `S${n}`,
  barcode: `B${n}`,
  nameAr,
  nameEn: null,
  baseUnit: 'pc',
  unitPrice,
  taxCodeId: uuid(900),
  taxRate: '15',
});
const BURGER = item(1, 'برجر', '20');
const CHEESE = item(2, 'جبنة إضافية', '3');
const TEA = item(3, 'شاي', '5');
const CATALOG = [BURGER, CHEESE, TEA];

const L1 = uuid(101);
const L2 = uuid(102);
const L3 = uuid(103);
const ORDER: TillOrder = {
  id: uuid(500),
  number: 12,
  kind: 'dine_in',
  tableName: '3',
  customerName: null,
  openedAt: '2026-12-22T10:00:00Z',
  unsent: 1,
  lines: [
    // Two burgers with cheese and no onion, one plain, and the cheese on its own again.
    {
      id: L1,
      itemId: BURGER.id,
      name: 'برجر',
      qty: 2,
      options: [
        { name: 'جبنة', itemId: CHEESE.id },
        { name: 'بدون بصل', itemId: null },
      ],
    },
    { id: L2, itemId: BURGER.id, name: 'برجر', qty: 1, options: [] },
    { id: L3, itemId: CHEESE.id, name: 'جبنة إضافية', qty: 3, options: [] },
  ],
};
const ALL = { [L1]: 2, [L2]: 1, [L3]: 3 };

const made = (pick: Record<string, number>, order = ORDER) => {
  const out = orderCart(order, pick, CATALOG);
  if (!out.ok) throw new Error(out.reason);
  return out;
};
const units = (cart: { item: CatalogItem; qty: number }[]) =>
  cart.map((l) => [l.item.nameAr, l.qty]);

describe('an order as a cart', () => {
  it('bills priced options as their own items and merges the same item', () => {
    const { cart, link } = made(ALL);
    expect(units(cart)).toEqual([
      ['برجر', 3],
      ['جبنة إضافية', 5],
    ]);
    expect(link.lines).toEqual([
      { id: L1, qty: 2, items: [BURGER.id, CHEESE.id] },
      { id: L2, qty: 1, items: [BURGER.id] },
      { id: L3, qty: 3, items: [CHEESE.id] },
    ]);
    expect(agrees(cart, link)).toBe(true);
  });

  it('takes part of the quantities, never more than what is left', () => {
    const { cart, link } = made({ [L1]: 1, [L3]: 99 });
    expect(units(cart)).toEqual([
      ['برجر', 1],
      ['جبنة إضافية', 4],
    ]);
    expect(link.lines.map((l) => [l.id, l.qty])).toEqual([
      [L1, 1],
      [L3, 3],
    ]);
    expect(agrees(cart, link)).toBe(true);
  });

  it('counts an option twice when two options are the same item', () => {
    const order = {
      ...ORDER,
      lines: [
        {
          ...ORDER.lines[0]!,
          options: [
            { name: 'جبنة', itemId: CHEESE.id },
            { name: 'جبنة', itemId: CHEESE.id },
          ],
        },
      ],
    };
    expect(units(made({ [L1]: 2 }, order).cart)).toEqual([
      ['برجر', 2],
      ['جبنة إضافية', 4],
    ]);
  });

  it('refuses nothing chosen, an unknown item and a tracked one', () => {
    expect(orderCart(ORDER, {}, CATALOG)).toEqual({ ok: false, reason: 'empty' });
    expect(orderCart(ORDER, ALL, [BURGER])).toEqual({
      ok: false,
      reason: 'missing',
      names: ['جبنة', 'جبنة إضافية'],
    });
    expect(orderCart(ORDER, ALL, [BURGER, { ...CHEESE, tracking: 'batch' }])).toMatchObject({
      reason: 'missing',
    });
  });

  it('notices a cart that no longer matches its lines', () => {
    const { cart, link } = made(ALL);
    expect(agrees(cart.slice(1), link)).toBe(false);
    expect(agrees([{ ...cart[0]!, qty: 2 }, cart[1]!], link)).toBe(false);
    expect(agrees([...cart, { item: TEA, qty: 1 }], link)).toBe(false);
    expect(itemUnits(link.lines).get(CHEESE.id)).toBe(5);
  });

  it('hides what unsynced sales already took, but not what the server knows', () => {
    const sale = (status: StoredSale['status'], lines: { id: string; qty: number }[]) =>
      ({ status, payload: JSON.stringify({ order: { id: ORDER.id, lines } }) }) as StoredSale;
    const taken = unsettledLinks([
      sale('pending', [{ id: L1, qty: 1 }]),
      sale('rejected', [{ id: L1, qty: 1 }]),
      sale('synced', [{ id: L2, qty: 1 }]),
      sale('failed', [{ id: L3, qty: 3 }]),
    ]);
    const [left] = lessTaken([ORDER], taken);
    expect(left!.lines.map((l) => [l.id, l.qty])).toEqual([
      [L2, 1],
      [L3, 3],
    ]);
    expect(lessTaken([ORDER], [{ lines: ORDER.lines }])).toEqual([]);
  });

  it('is titled by number and place', () => {
    expect(orderTitle(ORDER)).toBe('طلب 12، طاولة 3');
    expect(orderTitle({ number: 2, kind: 'takeaway', tableName: null })).toBe('طلب 2، سفري');
    expect(orderTitle({ number: 3, kind: 'dine_in', tableName: 'طاولة 9' })).toBe('طلب 3، طاولة 9');
  });
});

let n = 0;
/** A till whose server lists ORDER; syncing fails until `up` is set. */
async function setup(more: Partial<ComponentProps<typeof Cashier>> = {}, orders = [ORDER]) {
  const store = await openPosStore(`orders-${++n}`);
  await store.saveDevice({
    deviceId: uuid(700),
    keys: await generateDeviceKeys(),
    chain: { seq: 0, hash: '' },
    shiftId: uuid(701),
    reservedTo: 500,
    blockSize: 500,
  });
  const server = { up: false, orders };
  const call = (async (path: string) => {
    if (path.endsWith('/orders')) return server.orders;
    if (path.endsWith('/sync')) {
      if (!server.up) throw new ApiError(0, 'NETWORK_ERROR');
      const sales = await store.listSales('pending');
      return { results: sales.map((s) => ({ status: 'posted', seq: s.seq, id: 'x' })) };
    }
    throw new ApiError(0, 'NETWORK_ERROR');
  }) as Call;
  const view = render(
    <Cashier
      store={store}
      call={call}
      catalog={CATALOG}
      restaurant
      config={{
        companyId: 'c',
        companyName: 'مطعم',
        currency: 'SAR',
        countryCode: 'SA',
        deviceName: 'الكاشير 1',
        deviceCode: 'POS01',
      }}
      onShiftClosed={() => undefined}
      onLock={() => undefined}
      {...more}
    />,
  );
  return { store, server, call, view };
}

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const openOrders = async () => {
  press('الطلبات');
  return screen.findByRole('button', { name: /طلب 12/ });
};
const load = async () => {
  fireEvent.click(await openOrders());
  press('إضافة للسلة');
  await screen.findByRole('button', { name: 'إلغاء ربط الطلب' });
};
const total = () => screen.getByTestId('total').textContent;
const payButton = () => screen.getByRole<HTMLButtonElement>('button', { name: /دفع نقدي/ });
const pay = async () => {
  fireEvent.click(payButton());
  press('المبلغ بالضبط');
  press('تأكيد الدفع');
  await screen.findByText('فاتورة ضريبية مبسطة');
};
const payloadOf = (s: StoredSale) =>
  JSON.parse(s.payload) as {
    lines: { itemId: string; qty: string }[];
    order?: { id: string; lines: { id: string; qty: number }[] };
  };

afterEach(cleanup);

describe('the till paying an order', () => {
  it('signs the cart with the lines it pays, order last, and locks the cart', async () => {
    const { store } = await setup();
    await load();
    // 3 burgers at 20 and 5 cheese at 3, plus 15%.
    expect(total()).toContain('86.25');
    expect(screen.getByText('طلب 12، طاولة 3')).toBeTruthy();
    expect(screen.queryByLabelText('كمية برجر')).toBeNull();
    expect(screen.queryByRole('button', { name: 'حذف' })).toBeNull();
    const box = screen.getByRole('searchbox');
    fireEvent.change(box, { target: { value: 'B3' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(screen.getByRole('alert').textContent).toContain('مقفلة');
    expect(total()).toContain('86.25');

    await pay();
    expect(screen.getAllByText('طلب 12، طاولة 3').length).toBeGreaterThan(0);
    const [sale] = await store.listSales();
    const payload = payloadOf(sale!);
    expect(Object.keys(payload).at(-1)).toBe('order');
    expect(payload.lines.map((l) => [l.itemId, l.qty])).toEqual([
      [BURGER.id, '3'],
      [CHEESE.id, '5'],
    ]);
    expect(payload.order).toEqual({
      id: ORDER.id,
      lines: [
        { id: L1, qty: 2 },
        { id: L2, qty: 1 },
        { id: L3, qty: 3 },
      ],
    });
  });

  it('splits the bill, and does not offer an unsynced payment again', async () => {
    const { store, server } = await setup();
    fireEvent.click(await openOrders());
    press('لا شيء');
    // The first «برجر» row only.
    fireEvent.click(screen.getAllByRole('button', { name: 'زيادة برجر' })[0]!);
    press('إضافة للسلة');
    await screen.findByRole('button', { name: 'إلغاء ربط الطلب' });
    await pay();
    press('بيع جديد');
    const [first] = await store.listSales();
    expect(payloadOf(first!).order!.lines).toEqual([{ id: L1, qty: 1 }]);

    // Still offline: the server does not know, so the till takes it off itself.
    fireEvent.click(await openOrders());
    expect(screen.getAllByLabelText('كمية برجر').map((i) => (i as HTMLInputElement).value)).toEqual(
      ['1', '1'],
    );
    press('كل الطلبات');
    press('إغلاق');

    // Synced: the server's own list is taken as it is.
    server.up = true;
    server.orders = [{ ...ORDER, lines: [{ ...ORDER.lines[1]! }] }];
    fireEvent.click(await openOrders());
    expect(screen.getAllByLabelText('كمية برجر')).toHaveLength(1);
    expect((await store.listSales())[0]!.status).toBe('synced');
  });

  it('keeps the order with a held sale and hides its lines meanwhile', async () => {
    const { store } = await setup();
    await load();
    press('تعليق');
    await waitFor(() => expect(total()).toContain('0.00'));
    press('الطلبات');
    await screen.findByText('لا توجد طلبات بانتظار الدفع');
    press('إغلاق');
    press(/المعلّقة/);
    fireEvent.click(await screen.findByRole('button', { name: /طلب 12.*قطعة/ }));
    expect(total()).toContain('86.25');
    await pay();
    expect(payloadOf((await store.listSales())[0]!).order!.lines).toHaveLength(3);
  });

  it('empties the cart when the order is unlinked, and signs an ordinary sale without one', async () => {
    const { store } = await setup();
    await load();
    press('إلغاء ربط الطلب');
    expect(total()).toContain('0.00');
    fireEvent.click(screen.getByRole('button', { name: /شاي/ }));
    await pay();
    expect(payloadOf((await store.listSales())[0]!)).not.toHaveProperty('order');
  });

  it('puts an ordinary sale aside when an order is loaded', async () => {
    await setup();
    fireEvent.click(screen.getByRole('button', { name: /شاي/ }));
    await load();
    expect(total()).toContain('86.25');
    expect(screen.getByRole('button', { name: /المعلّقة \(1\)/ })).toBeTruthy();
  });

  it('will not sign an order for a server that does not take them', async () => {
    const { store, view } = await setup();
    await load();
    await waitFor(async () => expect(await store.loadDevice()).toBeTruthy());
    view.rerender(
      <Cashier
        store={store}
        call={(async () => []) as Call}
        catalog={CATALOG}
        restaurant={false}
        config={{
          companyId: 'c',
          companyName: 'مطعم',
          currency: 'SAR',
          countryCode: 'SA',
          deviceName: 'الكاشير 1',
          deviceCode: 'POS01',
        }}
        onShiftClosed={() => undefined}
        onLock={() => undefined}
      />,
    );
    expect(payButton().disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'الطلبات' })).toBeNull();
  });

  it('fetches the catalogue once for an item it lacks, then says which', async () => {
    const onRefresh = vi.fn(async () => true);
    await setup({ catalog: [BURGER], onRefresh });
    fireEvent.click(await openOrders());
    press('إضافة للسلة');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('جبنة'));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('says the list needs the network', async () => {
    const call = (async () => {
      throw new ApiError(0, 'NETWORK_ERROR');
    }) as Call;
    await setup({ call });
    press('الطلبات');
    await screen.findByText(/يحتاج إنترنت/);
  });

  it('opens straight on the order it was sent to, once', async () => {
    const onOrderOpened = vi.fn();
    await setup({ openOrder: ORDER.id, onOrderOpened });
    await screen.findByRole('button', { name: 'إضافة للسلة' });
    expect(onOrderOpened).toHaveBeenCalled();
  });
});

describe('/pos?order=', () => {
  it('waits for the PIN, learns from the server that orders are on, and clears the address', async () => {
    const store = await openPosStore(`orders-app-${++n}`);
    await store.saveDevice({
      deviceId: uuid(700),
      keys: await generateDeviceKeys(),
      chain: { seq: 0, hash: '' },
      shiftId: uuid(701),
      reservedTo: 500,
      blockSize: 500,
    });
    await store.setMeta('config', {
      companyId: 'c',
      companyName: 'مطعم',
      currency: 'SAR',
      countryCode: 'SA',
      deviceName: 'الكاشير 1',
      deviceCode: 'POS01',
    });
    await store.setMeta('pin', await hashPin('2580'));
    const call = (async (path: string) => {
      if (path === '/v1/me/access') return { access: { companyId: 'c', company: {} } };
      if (path.startsWith('/v1/pos/catalog')) return CATALOG;
      if (path.endsWith('/state')) return { restaurantOrders: true, paymentMethods: [] };
      if (path.endsWith('/orders')) return [ORDER];
      throw new ApiError(0, 'NETWORK_ERROR');
    }) as Call;
    window.history.replaceState(null, '', `/pos?order=${ORDER.id}`);
    render(<PosApp store={store} call={call} />);
    const pin = await screen.findByLabelText(/رمز|PIN/);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.change(pin, { target: { value: '2580' } });
    fireEvent.submit(pin.closest('form')!);
    await screen.findByRole('button', { name: 'إضافة للسلة' }, { timeout: 5000 });
    expect(window.location.search).toBe('');
    expect(await store.getMeta('restaurantOrders')).toBe(true);
    window.history.replaceState(null, '', '/');
  });
});
