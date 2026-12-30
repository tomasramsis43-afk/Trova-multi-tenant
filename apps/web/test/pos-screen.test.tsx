// The cashier screen, on a real IndexedDB store and real signing keys.
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Cashier } from '../components/pos/cashier';
import { ApiError } from '../lib/api';
import type { CatalogItem } from '../lib/pos/cart';
import { generateDeviceKeys } from '../lib/pos/device';
import type { Call } from '../lib/pos/shift';
import { openPosStore } from '../lib/pos/store';

const ITEM: CatalogItem = {
  id: '22222222-2222-4222-8222-222222222221',
  sku: 'WAT-600',
  barcode: '6281001',
  nameAr: 'مياه معدنية',
  nameEn: null,
  baseUnit: 'pc',
  unitPrice: '10',
  taxCodeId: '11111111-1111-4111-8111-111111111111',
  taxRate: '15',
};
const offline = (async () => {
  throw new ApiError(0, 'NETWORK_ERROR');
}) as Call;

let n = 0;
async function setup(
  catalog: CatalogItem[] = [ITEM],
  call: Call = offline,
  more: Partial<ComponentProps<typeof Cashier>> = {},
) {
  const store = await openPosStore(`screen-${++n}`);
  await store.saveDevice({
    deviceId: '33333333-3333-4333-8333-333333333333',
    keys: await generateDeviceKeys(),
    chain: { seq: 0, hash: '' },
    shiftId: '44444444-4444-4444-8444-444444444444',
    reservedTo: 500,
    blockSize: 500,
  });
  render(
    <Cashier
      store={store}
      call={call}
      returns
      catalog={catalog}
      config={{
        companyId: 'c',
        companyName: 'متجر',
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
  return store;
}
const scan = (code: string) => {
  const box = screen.getByRole('searchbox');
  fireEvent.change(box, { target: { value: code } });
  fireEvent.keyDown(box, { key: 'Enter' });
};
const payButton = () => screen.getByRole('button', { name: /دفع نقدي/ }) as HTMLButtonElement;

afterEach(() => {
  cleanup();
  // A printed slip stays in the page until the next print.
  document.querySelectorAll('.pos-print').forEach((e) => e.remove());
});

describe('cashier', () => {
  it('adds a scanned barcode and totals it with tax', async () => {
    await setup();
    scan('6281001');
    scan('6281001');
    expect(screen.getByTestId('total').textContent).toContain('23.00');
  });

  it('reads a scale label: the item, its weight, and a quantity that is not edited', async () => {
    // 21 + item 00042 + 350 grams + check digit, at 10 the kilogram.
    await setup([{ ...ITEM, sku: '42', baseUnit: 'كجم' }], offline, { scalePrefix: '21' });
    scan('2100042003507');
    scan('2100042003507');
    expect(screen.getByTestId('total').textContent).toContain('8.06');
    expect(screen.queryByRole('textbox', { name: /كمية/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'حذف' })).toHaveLength(2);
  });

  it('stays up and blocks payment when the cart is worth nothing', async () => {
    await setup([{ ...ITEM, unitPrice: '0' }]);
    scan('6281001');
    expect(screen.getByRole('alert').textContent).toContain('صفر');
    expect(payButton().disabled).toBe(true);
  });

  it('blocks payment when the discount is above the cashier limit', async () => {
    await setup();
    scan('6281001');
    fireEvent.change(screen.getByLabelText('نسبة الخصم'), { target: { value: '11' } });
    expect(payButton().disabled).toBe(true);
  });

  it('takes a cash sale offline: change shown, sale signed and queued', async () => {
    const store = await setup();
    scan('6281001');
    fireEvent.click(payButton());
    fireEvent.change(screen.getByLabelText('المبلغ المستلم'), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: 'تأكيد الدفع' }));
    await screen.findByText('فاتورة ضريبية مبسطة');
    expect(screen.getByTestId('change').textContent).toContain('8.50');
    expect(screen.getByTestId('receipt-number').textContent).toBe('POS01-1');
    await waitFor(async () => expect(await store.listSales('pending')).toHaveLength(1));
  });

  it('asks for the prescription and recipient before selling a controlled medicine', async () => {
    const drug = {
      ingredient: 'tramadol',
      key: 'tramadol',
      strength: null,
      form: null,
      prescription: true,
      controlled: true,
    };
    const store = await setup([{ ...ITEM, drug }], offline, { pharmacyRx: true });
    scan('6281001');
    expect(payButton().disabled).toBe(true);
    for (const [label, value] of [
      ['رقم الوصفة', 'R1'],
      ['اسم الطبيب', 'د. سالم'],
      ['اسم المستلم', 'أحمد'],
      ['رقم هوية المستلم', '1020'],
    ]) {
      fireEvent.change(screen.getByLabelText(label!), { target: { value } });
    }
    expect(payButton().disabled).toBe(false);
    fireEvent.click(payButton());
    fireEvent.change(screen.getByLabelText('المبلغ المستلم'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: 'تأكيد الدفع' }));
    await screen.findByText('فاتورة ضريبية مبسطة');
    const [sale] = await store.listSales('pending');
    expect(JSON.parse(sale!.payload).rx).toEqual({
      rxNumber: 'R1',
      doctor: 'د. سالم',
      recipientName: 'أحمد',
      recipientId: '1020',
    });
  });

  it('warns of an interaction and puts the sale in the patient file by phone', async () => {
    const med = (id: string, code: string, name: string, part: string) => ({
      ...ITEM,
      id,
      barcode: code,
      nameAr: name,
      drug: {
        ingredient: part,
        key: part,
        parts: [part],
        strength: null,
        form: null,
        prescription: false,
      },
    });
    const store = await setup(
      [
        med(ITEM.id, '1', 'دواء أ', 'warfarin'),
        med('22222222-2222-4222-8222-222222222222', '2', 'دواء ب', 'aspirin'),
      ],
      offline,
      {
        pharmacyRx: true,
        interactions: [{ a: 'aspirin', b: 'warfarin', severity: 'major', note: null }],
      },
    );
    scan('1');
    expect(screen.queryByText(/تعارض شديد/)).toBeNull();
    scan('2');
    expect(screen.getByText('تعارض شديد: دواء أ + دواء ب')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('جوال المريض (لملفه الدوائي)'), {
      target: { value: '0500123456' },
    });
    // A warning never blocks the sale.
    fireEvent.click(payButton());
    fireEvent.change(screen.getByLabelText('المبلغ المستلم'), { target: { value: '23' } });
    fireEvent.click(screen.getByRole('button', { name: 'تأكيد الدفع' }));
    await screen.findByText('فاتورة ضريبية مبسطة');
    const [sale] = await store.listSales('pending');
    expect(JSON.parse(sale!.payload).patientPhone).toBe('0500123456');
  });

  it('adds a medicine by its box, and more boxes by the line button', async () => {
    const drug = {
      ingredient: 'paracetamol',
      key: 'paracetamol',
      parts: ['paracetamol'],
      strength: null,
      form: null,
      prescription: false,
      packs: [{ unit: 'علبة', factor: 3 }],
      scanQty: 3,
    };
    await setup([{ ...ITEM, barcode: '7', nameAr: 'باندول', drug }], offline, {
      pharmacyRx: true,
    });
    scan('7');
    const qty = () => (screen.getByLabelText('كمية باندول') as HTMLInputElement).value;
    expect(qty()).toBe('3');
    fireEvent.click(screen.getByLabelText('إضافة علبة من باندول'));
    expect(qty()).toBe('6');
  });

  it('holds a sale and brings it back', async () => {
    await setup();
    scan('6281001');
    fireEvent.click(screen.getByRole('button', { name: 'تعليق' }));
    await waitFor(() => expect(screen.getByTestId('total').textContent).toContain('0.00'));
    fireEvent.click(screen.getByRole('button', { name: /المعلّقة/ }));
    fireEvent.click(await screen.findByRole('button', { name: /قطعة/ }));
    expect(screen.getByTestId('total').textContent).toContain('11.50');
  });

  const sellThree = async () => {
    for (let i = 0; i < 3; i++) scan('6281001');
    fireEvent.click(payButton());
    fireEvent.change(screen.getByLabelText('المبلغ المستلم'), { target: { value: '34.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'تأكيد الدفع' }));
    fireEvent.click(await screen.findByRole('button', { name: 'بيع جديد' }));
  };
  const lookUp = (number: string) => {
    fireEvent.click(screen.getByRole('button', { name: 'مرتجع' }));
    fireEvent.change(screen.getByLabelText(/رقم الفاتورة/), { target: { value: number } });
    fireEvent.click(screen.getByRole('button', { name: 'بحث' }));
  };

  it('takes goods back offline, and offers only what is left the next time', async () => {
    const store = await setup();
    await sellThree();
    lookUp('1');
    fireEvent.click(await screen.findByRole('button', { name: 'زيادة مرتجع مياه معدنية' }));
    expect(screen.getByTestId('refund').textContent).toContain('11.50');
    fireEvent.click(screen.getByRole('button', { name: 'رد المبلغ نقدًا' }));
    await screen.findByText('إشعار دائن مبسط');
    expect(screen.getByTestId('receipt-number').textContent).toBe('POS01-2');

    const [sale, back] = await store.listSales();
    const payload = JSON.parse(back!.payload);
    expect(payload).toMatchObject({
      kind: 'return',
      seq: 2,
      originalTxnId: sale!.clientTxnId,
      total: '11.5',
      lines: [{ lineNo: 1, qty: '1' }],
    });

    fireEvent.click(screen.getByRole('button', { name: 'بيع جديد' }));
    lookUp('pos01-1');
    const qty = (await screen.findByLabelText('كمية مرتجع مياه معدنية')) as HTMLInputElement;
    fireEvent.change(qty, { target: { value: '9' } });
    expect(qty.value).toBe('2');
    fireEvent.click(screen.getByRole('button', { name: 'رجوع' }));

    fireEvent.click(screen.getByRole('button', { name: 'إغلاق الوردية' }));
    expect(screen.getByText('مرتجعات نقدية في الوردية (1)')).toBeTruthy();
    expect(screen.getByText('-11.50')).toBeTruthy();
  });

  it('asks the server about a sale from another till, and says so when it cannot', async () => {
    let up = false;
    const call = (async (path: string) => {
      if (!up) throw new ApiError(0, 'NETWORK_ERROR');
      expect(path).toContain('/returnable?number=POS02-7');
      return {
        txnId: '55555555-5555-4555-8555-555555555555',
        number: 'POS02-7',
        soldAt: '2027-01-10T09:00:00.000Z',
        lines: [{ lineNo: 1, name: 'شاي', qty: '3', net: '10', tax: '1.5', returned: '1' }],
      };
    }) as Call;
    await setup([ITEM], call);
    lookUp('POS02-7');
    await screen.findByText(/ليست محفوظة على هذا الجهاز/);
    up = true;
    fireEvent.click(screen.getByRole('button', { name: 'بحث' }));
    fireEvent.click(await screen.findByRole('button', { name: 'زيادة مرتجع شاي' }));
    // The second of three units of 10.00 + 1.50: 3.34 + 0.50, as the server's credit note has it.
    expect(screen.getByTestId('refund').textContent).toContain('3.84');
  });

  it('takes a weighed line back whole, with a quantity the server accepts', async () => {
    const call = (async () => ({
      txnId: '55555555-5555-4555-8555-555555555555',
      number: 'POS02-7',
      soldAt: '2027-01-10T09:00:00.000Z',
      lines: [{ lineNo: 1, name: 'جبنة', qty: '1.35', net: '13.5', tax: '2.03', returned: '0' }],
    })) as Call;
    await setup([ITEM], call);
    lookUp('POS02-7');
    const qty = (await screen.findByLabelText('كمية مرتجع جبنة')) as HTMLInputElement;
    const more = screen.getByRole('button', { name: 'زيادة مرتجع جبنة' });
    fireEvent.click(more);
    expect(qty.value).toBe('1.35');
    fireEvent.click(screen.getByRole('button', { name: 'إنقاص مرتجع جبنة' }));
    expect(qty.value).toBe('0');
  });

  it('prints the receipt on its own page, by itself when asked to, and again from the list', async () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    const store = await setup();
    await sellThree();
    expect(print).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'الإيصالات' }));
    fireEvent.click(screen.getByRole('button', { name: 'إعدادات الطباعة' }));
    fireEvent.change(screen.getByLabelText('عرض ورق الطابعة'), { target: { value: '58' } });
    fireEvent.click(screen.getByLabelText(/تلقائيًا/));
    fireEvent.click(screen.getByRole('button', { name: 'تم' }));
    await waitFor(async () =>
      expect(await store.getMeta('print')).toEqual({ paper: 58, auto: true }),
    );

    await sellThree();
    expect(print).toHaveBeenCalledTimes(1);
    const slips = document.querySelectorAll('body > .pos-print');
    expect(slips).toHaveLength(1);
    expect(slips[0]!.textContent).toContain('POS01-2');
    expect(document.getElementById('pos-print-page')!.textContent).toMatch(/size: 58mm \d+mm/);

    fireEvent.click(screen.getByRole('button', { name: 'الإيصالات' }));
    fireEvent.click(screen.getByRole('button', { name: /POS01-1/ }));
    // Opening an old receipt prints nothing until asked.
    expect(print).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'طباعة' }));
    expect(print).toHaveBeenCalledTimes(2);
    expect(document.querySelector('.pos-print')!.textContent).toContain('POS01-1');
    print.mockRestore();
  });
});

describe('payment by other methods', () => {
  const CARD = { id: '66666666-6666-4666-8666-666666666666', name: 'مدى' };
  const openPay = async () => {
    scan('6281001');
    scan('6281001');
    fireEvent.click(screen.getByRole('button', { name: /دفع \(F9\)/ }));
    fireEvent.click(screen.getByRole('button', { name: 'مدى' }));
  };
  const confirm = () => screen.getByRole('button', { name: 'تأكيد الدفع' }) as HTMLButtonElement;

  it('takes the whole sale by card, and gives it back the same way', async () => {
    const store = await setup([ITEM], offline, { methods: [CARD] });
    await openPay();
    fireEvent.click(confirm());
    await screen.findByText('فاتورة ضريبية مبسطة');
    expect(screen.queryByTestId('change')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'بيع جديد' }));

    fireEvent.click(screen.getByRole('button', { name: 'مرتجع' }));
    fireEvent.change(screen.getByLabelText(/رقم الفاتورة/), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'بحث' }));
    fireEvent.click(await screen.findByRole('button', { name: 'زيادة مرتجع مياه معدنية' }));
    fireEvent.click(screen.getByRole('button', { name: 'رد المبلغ عبر مدى' }));
    await screen.findByText('رُد عبر مدى');

    const [sale, back] = (await store.listSales()).map((s) => JSON.parse(s.payload));
    expect(sale.payments).toEqual([{ methodId: CARD.id, amount: '23' }]);
    expect(back).toMatchObject({ kind: 'return', methodId: CARD.id, total: '11.5' });

    fireEvent.click(screen.getByRole('button', { name: 'بيع جديد' }));
    fireEvent.click(screen.getByRole('button', { name: 'إغلاق الوردية' }));
    expect(screen.getByText('مبيعات نقدية في الوردية (0)')).toBeTruthy();
    expect(screen.getByText('مدى (خارج الصندوق)').parentElement!.textContent).toContain('11.50');
  });

  it('splits a sale between card and cash, and refuses more than the total', async () => {
    const store = await setup([ITEM], offline, { methods: [CARD] });
    await openPay();
    const part = screen.getByLabelText('المبلغ المدفوع عبر مدى');
    for (const wrong of ['23.01', '0', 'abc']) {
      fireEvent.change(part, { target: { value: wrong } });
      expect(confirm().disabled).toBe(true);
    }
    fireEvent.change(part, { target: { value: '15' } });
    expect(screen.getByTestId('cash-due').textContent).toBe('8.00');
    expect(confirm().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('المبلغ المستلم'), { target: { value: '10' } });
    fireEvent.click(confirm());
    await screen.findByText('فاتورة ضريبية مبسطة');
    expect(screen.getByTestId('change').textContent).toBe('2.00');
    const [sale] = await store.listSales();
    expect(JSON.parse(sale!.payload).payments).toEqual([{ methodId: CARD.id, amount: '15' }]);
  });

  it('signs a cash sale without naming payments, as an older server expects', async () => {
    const store = await setup();
    scan('6281001');
    fireEvent.click(payButton());
    expect(screen.queryByRole('group', { name: 'طريقة الدفع' })).toBeNull();
    fireEvent.change(screen.getByLabelText('المبلغ المستلم'), { target: { value: '20' } });
    fireEvent.click(confirm());
    await screen.findByText('فاتورة ضريبية مبسطة');
    const [sale] = await store.listSales();
    expect(sale!.payload).not.toContain('payments');
    expect(sale!.payload).not.toContain('lotCode');
  });
});

describe('tracked items', () => {
  const MILK: CatalogItem = {
    ...ITEM,
    id: '22222222-2222-4222-8222-222222222222',
    sku: 'MILK',
    barcode: '777',
    nameAr: 'حليب',
    tracking: 'batch',
    lots: [
      { code: 'OLD', qty: '4', expiryDate: '2020-01-01' },
      { code: 'B1', qty: '2', expiryDate: '2099-01-01' },
      { code: 'B2', qty: '5', expiryDate: null },
    ],
  };
  const PHONE: CatalogItem = {
    ...ITEM,
    id: '22222222-2222-4222-8222-222222222223',
    sku: 'PHONE',
    barcode: '888',
    nameAr: 'هاتف',
    tracking: 'serial',
    lots: [
      { code: 'SN-1', qty: '1', expiryDate: null },
      { code: 'SN-2', qty: '1', expiryDate: null },
    ],
  };
  const pay = async () => {
    fireEvent.click(payButton());
    fireEvent.click(screen.getByRole('button', { name: 'المبلغ بالضبط' }));
    fireEvent.click(screen.getByRole('button', { name: 'تأكيد الدفع' }));
    fireEvent.click(await screen.findByRole('button', { name: 'بيع جديد' }));
  };

  it('asks which batch, never sells an expired one, and stops at what the batch holds', async () => {
    const store = await setup([MILK, PHONE]);
    scan('777');
    expect((screen.getByRole('button', { name: /OLD/ }) as HTMLButtonElement).disabled).toBe(true);
    const box = screen.getByLabelText('امسح أو اكتب التشغيلة');
    fireEvent.change(box, { target: { value: 'old' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(screen.getByRole('alert').textContent).toContain('انتهت صلاحية');
    fireEvent.change(box, { target: { value: 'b1' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    // The next one scanned is taken from the same batch without asking.
    scan('777');
    const more = screen.getByRole('button', { name: 'زيادة حليب B1' }) as HTMLButtonElement;
    expect(more.disabled).toBe(true);
    // B1 is used up, so the only batch left is taken.
    scan('777');
    expect(screen.getByLabelText('كمية حليب B2')).toBeTruthy();
    await pay();
    const [sale] = await store.listSales();
    expect(JSON.parse(sale!.payload).lines).toMatchObject([
      { itemId: MILK.id, qty: '2', lotCode: 'B1' },
      { itemId: MILK.id, qty: '1', lotCode: 'B2' },
    ]);
    // Sold offline: B1 is no longer offered, and B2 has 4 left.
    scan('777');
    const qty = screen.getByLabelText('كمية حليب B2') as HTMLInputElement;
    fireEvent.change(qty, { target: { value: '9' } });
    expect(qty.value).toBe('4');
  });

  it('sells a scanned serial once, and prints it', async () => {
    await setup([MILK, PHONE]);
    scan('sn-2');
    scan('sn-2');
    expect(screen.getByRole('alert').textContent).toContain('في السلة أو تم بيعه');
    scan('888');
    expect(screen.queryByRole('button', { name: 'SN-2' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'SN-1' }));
    fireEvent.click(payButton());
    fireEvent.click(screen.getByRole('button', { name: 'المبلغ بالضبط' }));
    fireEvent.click(screen.getByRole('button', { name: 'تأكيد الدفع' }));
    await screen.findByText('فاتورة ضريبية مبسطة');
    expect(document.querySelector('.pos-receipt')!.textContent).toContain('SN-2');
    fireEvent.click(screen.getByRole('button', { name: 'بيع جديد' }));
    await waitFor(() => {
      scan('sn-1');
      expect(screen.getByRole('alert').textContent).toContain('تم بيعه');
    });
  });

  it('will not sell a held sale whose serial was sold in the meantime', async () => {
    await setup([PHONE]);
    scan('sn-1');
    fireEvent.click(screen.getByRole('button', { name: 'تعليق' }));
    await waitFor(() => expect(payButton().disabled).toBe(true));
    scan('sn-1');
    await pay();
    fireEvent.click(screen.getByRole('button', { name: /المعلّقة/ }));
    fireEvent.click(await screen.findByRole('button', { name: /قطعة/ }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('لا تكفي'));
    expect(payButton().disabled).toBe(true);
  });
});

describe('prices as the customer pays them', () => {
  const inside: CatalogItem = {
    ...ITEM,
    id: '22222222-2222-4222-8222-222222222222',
    sku: 'G',
    barcode: '46',
    nameAr: 'شامل',
    unitPrice: '40',
    priceWithTax: '46',
  };
  const before: CatalogItem = { ...ITEM, barcode: '40', nameAr: 'قبل', unitPrice: '40' };
  const shown = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) });

  it('shows 46 for both kinds of item, and the tax as part of the total', async () => {
    const store = await setup([inside, before]);
    expect(shown('شامل').textContent).toContain('46.00');
    expect(shown('قبل').textContent).toContain('46.00');
    scan('46');
    expect(screen.getByTestId('total').textContent).toContain('46.00');
    expect(screen.getByTestId('tax-included').textContent).toBe('6.00');
    scan('40');
    expect(screen.getByTestId('total').textContent).toContain('92.00');
    expect(screen.queryByText('40.00')).toBeNull();
    fireEvent.change(screen.getByLabelText('نسبة الخصم'), { target: { value: '10' } });
    expect(screen.getByText('الإجمالي قبل الخصم').nextSibling!.textContent).toBe('92.00');
    expect(screen.getByTestId('discounted').textContent).toBe('9.20');
    expect(screen.getByTestId('total').textContent).toContain('82.80');
    fireEvent.change(screen.getByLabelText('نسبة الخصم'), { target: { value: '' } });

    fireEvent.click(payButton());
    fireEvent.change(screen.getByLabelText('المبلغ المستلم'), { target: { value: '92' } });
    fireEvent.click(screen.getByRole('button', { name: 'تأكيد الدفع' }));
    await screen.findByText('فاتورة ضريبية مبسطة');
    const receipt = document.querySelector('.pos-receipt')!;
    expect(receipt.querySelector('th:last-child')!.textContent).toBe('شامل الضريبة');
    expect([...receipt.querySelectorAll('td:last-child')].map((c) => c.textContent)).toEqual([
      '46.00',
      '46.00',
    ]);
    expect(receipt.textContent).toContain('الإجمالي قبل الضريبة80.00');

    const [sale] = await store.listSales();
    const lines = JSON.parse(sale!.payload).lines;
    expect(lines[0]).toMatchObject({ unitPrice: '46', priceIncludesTax: true });
    expect(lines[1]).toMatchObject({ unitPrice: '40' });
    expect(lines[1]).not.toHaveProperty('priceIncludesTax');

    // Offline, the device splits its own receipt the same way.
    fireEvent.click(screen.getByRole('button', { name: 'بيع جديد' }));
    fireEvent.click(screen.getByRole('button', { name: 'مرتجع' }));
    fireEvent.change(screen.getByLabelText(/رقم الفاتورة/), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'بحث' }));
    fireEvent.click(await screen.findByRole('button', { name: 'زيادة مرتجع شامل' }));
    expect(screen.getByTestId('refund').textContent).toContain('46.00');
  });
});
