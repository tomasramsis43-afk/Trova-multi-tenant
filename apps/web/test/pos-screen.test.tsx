// The cashier screen, on a real IndexedDB store and real signing keys.
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
async function setup(catalog: CatalogItem[] = [ITEM], call: Call = offline) {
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

afterEach(cleanup);

describe('cashier', () => {
  it('adds a scanned barcode and totals it with tax', async () => {
    await setup();
    scan('6281001');
    scan('6281001');
    expect(screen.getByTestId('total').textContent).toContain('23.00');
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
