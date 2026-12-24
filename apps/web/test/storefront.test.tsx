import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: nav.push }),
  usePathname: () => '/s/noor',
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));

import SiteHome from '../app/s/[slug]/page';
import { CartView } from '../components/storefront/cart-view';
import { addToCart, attemptKey, parseCart, readCart, setQty } from '../lib/storefront/cart';
import { accentColors, contrast, safeHref, whatsappHref } from '../lib/storefront/safe';

const P1 = '11111111-1111-4111-8111-111111111111';
const M1 = '22222222-2222-4222-8222-222222222222';
const BASE = '/v1/public/sites/noor';

type Reply = { status: number; body?: unknown } | 'offline';
let replies: Record<string, Reply[]>;
let calls: { path: string; body: Record<string, unknown> | undefined }[];

const ok = (body: unknown, status = 200): Reply => ({ status, body });
const quote = (total: string) => ({
  lines: [
    {
      productId: P1,
      name: 'قهوة',
      imageId: null,
      qty: 2,
      price: '23',
      total: '46',
      problem: null,
    },
  ],
  goods: '46',
  delivery: '0',
  tax: '6',
  total,
  belowMinimum: false,
});
const checkout = {
  currency: 'SAR',
  methods: [{ id: M1, name: 'استلام من المحل', kind: 'pickup', feeWithTax: '0', freeOver: null }],
  cod: true,
  bankTransfer: false,
  minOrder: null,
  note: null,
};

beforeEach(() => {
  nav.push.mockReset();
  localStorage.clear();
  calls = [];
  replies = {
    [`${BASE}/checkout`]: [ok(checkout)],
    [`${BASE}/cart`]: [ok(quote('46'))],
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const path = url.replace(/^https?:\/\/[^/]+/, '');
      calls.push({ path, body: init.body ? JSON.parse(String(init.body)) : undefined });
      // A queue per path; the last reply repeats.
      const queue = replies[path] ?? [{ status: 404, body: { code: 'NOT_FOUND' } }];
      const r = queue.length > 1 ? queue.shift()! : queue[0]!;
      if (r === 'offline') throw new TypeError('offline');
      return new Response(JSON.stringify(r.body), { status: r.status });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const orders = () => calls.filter((c) => c.path === `${BASE}/orders`).map((c) => c.body!);
const confirm = (name: string | RegExp = 'تأكيد الطلب') =>
  screen.getByRole<HTMLButtonElement>('button', { name });

async function fillCheckout() {
  addToCart('noor', P1, 2);
  render(<CartView slug="noor" />);
  await screen.findByTestId('total');
  fireEvent.change(screen.getByLabelText('الاسم'), { target: { value: 'سارة' } });
  fireEvent.change(screen.getByLabelText('رقم الجوال'), { target: { value: '٠٥٠١٢٣٤٥٦٧' } });
}

describe('the cart in storage', () => {
  it('drops what it cannot read and merges duplicates', () => {
    expect(parseCart('{broken')).toEqual([]);
    expect(parseCart('{"a":1}')).toEqual([]);
    expect(
      parseCart(
        JSON.stringify([
          null,
          { productId: 'x', qty: 1 },
          { productId: P1, qty: -1 },
          { productId: P1, qty: 998 },
          { productId: P1, qty: 5 },
        ]),
      ),
    ).toEqual([{ productId: P1, qty: 999 }]);
  });

  it('keeps one cart per site', () => {
    addToCart('noor', P1, 2);
    setQty('noor', P1, 3);
    expect(readCart('noor')).toEqual([{ productId: P1, qty: 3 }]);
    expect(readCart('other')).toEqual([]);
  });

  it('still works when storage is blocked', () => {
    const blocked = () => {
      throw new Error('blocked');
    };
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
    addToCart('private', P1);
    expect(readCart('private')).toEqual([{ productId: P1, qty: 1 }]);
    expect(attemptKey('private')).toBe(attemptKey('private'));
  });
});

describe('company input', () => {
  it('keeps any accent readable', () => {
    for (const accent of ['#ffffff', '#ffff00', '#000000', '#777777', '#ff5a5f', '#0a63d1', 'x']) {
      const c = accentColors(accent);
      expect(contrast(c.on, c.accent)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(c.ink, '#f4f5f7')).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('only lets safe links through', () => {
    for (const bad of [
      'javascript:alert(1)',
      ' JavaScript:alert(1)',
      'data:text/html,x',
      'http://a.example',
      '//evil.example',
      'https://user:pw@evil.example',
      'mailto:a@b.co?bcc=c@d.co',
      'tel:1;x',
    ]) {
      expect(safeHref(bad)).toBeNull();
    }
    expect(safeHref('https://instagram.com/noor')).toBe('https://instagram.com/noor');
    expect(whatsappHref('050 123 4567')).toBe('https://wa.me/966501234567');
    expect(whatsappHref('01012345678')).toBe('https://wa.me/201012345678');
    expect(whatsappHref('+971 50 123 4567')).toBe('https://wa.me/971501234567');
  });
});

describe('checkout', () => {
  it('asks again when the price changed, then orders and empties the cart', async () => {
    replies[`${BASE}/cart`] = [ok(quote('46')), ok(quote('50'))];
    replies[`${BASE}/orders`] = [
      { status: 409, body: { code: 'PRICE_CHANGED', total: '50' } },
      ok({ number: 7, total: '50' }, 201),
    ];
    await fillCheckout();
    fireEvent.click(confirm());
    const again = await screen.findByRole<HTMLButtonElement>('button', {
      name: 'تأكيد الطلب بالإجمالي الجديد',
    });
    await waitFor(() => expect(again.disabled).toBe(false));
    expect(screen.getByTestId('total').textContent).toBe('50.00 ر.س');
    expect(nav.push).not.toHaveBeenCalled();
    fireEvent.click(again);
    await waitFor(() => expect(nav.push).toHaveBeenCalled());
    const [first, second] = orders();
    expect(first).toMatchObject({
      expectedTotal: '46',
      phone: '0501234567',
      deliveryMethodId: M1,
      paymentMethod: 'cod',
      city: null,
      lines: [{ productId: P1, qty: 2 }],
    });
    expect(second!.expectedTotal).toBe('50');
    expect(second!.key).toBe(first!.key);
    expect(nav.push).toHaveBeenCalledWith(`/s/noor/orders/${String(first!.key)}`);
    expect(readCart('noor')).toEqual([]);
  });

  it.each([
    ['inside', 'خصم الكوبون (شامل الضريبة)'],
    ['mixed', 'خصم الكوبون'],
    [undefined, 'خصم الكوبون (قبل الضريبة)'],
  ])('words a %s coupon by the terms of its figure', async (discountTax, words) => {
    replies[`${BASE}/cart`] = [ok({ ...quote('36'), discount: '10', discountTax })];
    await fillCheckout();
    expect(screen.getByText(words).textContent).toBe(words);
  });

  it('sends the same key when retrying after the connection dropped', async () => {
    replies[`${BASE}/orders`] = ['offline', ok({ number: 8, total: '46' })];
    await fillCheckout();
    fireEvent.click(confirm());
    await screen.findByText(/تعذر الاتصال/);
    expect(readCart('noor')).toHaveLength(1);
    fireEvent.click(confirm());
    await waitFor(() => expect(nav.push).toHaveBeenCalled());
    const [first, second] = orders();
    expect(first!.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(second!.key).toBe(first!.key);
  });

  it('says so in Arabic when there were too many attempts', async () => {
    replies[`${BASE}/orders`] = [{ status: 429, body: { code: 'TOO_MANY_ATTEMPTS' } }];
    await fillCheckout();
    fireEvent.click(confirm());
    await screen.findByText(/محاولات كثيرة/);
  });

  it('explains a short line and fixes it in one press', async () => {
    const short = quote('46');
    replies[`${BASE}/cart`] = [
      ok({ ...short, lines: [{ ...short.lines[0], problem: 'SHORT', left: 1 }] }),
    ];
    addToCart('noor', P1, 2);
    render(<CartView slug="noor" />);
    fireEvent.click(await screen.findByRole('button', { name: 'اجعل الكمية 1' }));
    expect(readCart('noor')).toEqual([{ productId: P1, qty: 1 }]);
    expect(confirm().disabled).toBe(true);
  });

  it('gives no number when the server keeps it, and allows lowering the quantity', async () => {
    const short = quote('46');
    replies[`${BASE}/cart`] = [ok({ ...short, lines: [{ ...short.lines[0], problem: 'SHORT' }] })];
    addToCart('noor', P1, 20);
    render(<CartView slug="noor" />);
    await screen.findByText(/أكبر من المتاح/);
    fireEvent.click(screen.getByRole('button', { name: 'إنقاص الكمية' }));
    expect(readCart('noor')).toEqual([{ productId: P1, qty: 19 }]);
  });

  it('tells a visitor the shop is closed', async () => {
    replies[`${BASE}/checkout`] = [{ status: 404, body: { code: 'SHOP_CLOSED' } }];
    addToCart('noor', P1);
    render(<CartView slug="noor" />);
    await screen.findByText('المتجر لا يستقبل طلبات حاليًا.');
    expect(screen.queryByRole('button', { name: 'تأكيد الطلب' })).toBeNull();
  });
});

describe('the home page', () => {
  it('shows no shop when it is closed, and no link for a bad address', async () => {
    replies[BASE] = [
      ok({
        name: 'مؤسسة النور',
        tagline: null,
        about: null,
        accent: '#0a63d1',
        logoId: null,
        coverId: null,
        services: [],
        phone: '0501234567',
        whatsapp: null,
        email: null,
        address: 'الرياض',
        mapUrl: 'javascript:alert(1)',
        hours: null,
        social: {},
        contactForm: false,
        legal: null,
        pages: [],
        shop: null,
      }),
    ];
    render(await SiteHome({ params: Promise.resolve({ slug: 'noor' }) }));
    expect(screen.queryByRole('link', { name: 'تسوّق الآن' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'افتح على الخريطة' })).toBeNull();
    expect(screen.getByRole('link', { name: 'اتصل بنا' }).getAttribute('href')).toBe(
      'tel:0501234567',
    );
    expect(screen.queryByRole('heading', { name: 'من نحن' })).toBeNull();
  });

  it('never fetches an address that is not a slug', async () => {
    await expect(SiteHome({ params: Promise.resolve({ slug: '../admin' }) })).rejects.toThrow(
      'NOT_FOUND',
    );
    expect(calls).toEqual([]);
  });
});
