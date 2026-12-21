// The cashier screen, on a real IndexedDB store and real signing keys.
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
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
async function setup(catalog: CatalogItem[] = [ITEM]) {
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
      call={offline}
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
});
