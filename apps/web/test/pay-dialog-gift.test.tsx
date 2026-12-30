// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PayDialog } from '../components/pos/pay-dialog';

afterEach(cleanup);

const METHODS = [{ id: 'g', name: 'بطاقة هدية', isGiftCard: true }];

it('takes a gift card only once its balance covers the amount', async () => {
  const onPay = vi.fn();
  const cardBalance = vi.fn(async () => '50');
  render(
    <PayDialog
      total="40"
      currency="SAR"
      methods={METHODS}
      busy={false}
      onPay={onPay}
      onClose={() => undefined}
      cardBalance={cardBalance}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'بطاقة هدية' }));
  const confirm = screen.getByRole<HTMLButtonElement>('button', { name: 'تأكيد الدفع' });
  expect(confirm.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('رمز البطاقة أو جوال العميل'), {
    target: { value: 'ab 1234' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'التحقق من الرصيد' }));
  await waitFor(() => expect(confirm.disabled).toBe(false));
  expect(cardBalance).toHaveBeenCalledWith('AB1234');
  fireEvent.click(confirm);
  expect(onPay.mock.calls[0]![0].payments).toEqual([
    { methodId: 'g', name: 'بطاقة هدية', amount: '40', card: 'AB1234' },
  ]);
});
