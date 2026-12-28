import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dispense } from '../components/pharmacy/dispense';

const api = vi.fn();
vi.mock('../lib/api', async (original) => ({
  ...(await original<typeof import('../lib/api')>()),
  api: (...args: unknown[]) => api(...args),
}));
vi.mock('../lib/session', () => ({ useSession: () => ({ access: { companyId: 'c' } }) }));

afterEach(cleanup);

const insurer = { id: 'i1', name: 'تأمين', copayPercent: 20, copayMax: null, isActive: true };

describe('pharmacy: dispensing screen', () => {
  it('shows the split the server worked out and sends it back with the sale', async () => {
    api.mockImplementation(async (path: string) => {
      if (path.endsWith('/options')) {
        return {
          warehouses: [
            {
              id: 'w1',
              nameAr: 'الرئيسي',
              accounts: [{ id: 'a1', code: '1101', nameAr: 'الصندوق' }],
            },
          ],
        };
      }
      if (path.includes('/insurance/items?')) {
        return [{ itemId: 'm1', name: 'بانادول', qty: '6.0000', ingredient: 'Paracetamol' }];
      }
      if (path.endsWith('/quote')) {
        return {
          lines: [{ itemId: 'm1', name: 'بانادول', qty: '2', lotCode: 'G1', amount: '230' }],
          total: '230',
          copayPercent: 20,
          patientShare: '46',
          insurerShare: '184',
        };
      }
      return { number: 'INV-7' };
    });
    render(<Dispense insurers={[insurer]} onSold={() => undefined} />);
    const search = await screen.findByRole('searchbox');
    fireEvent.change(search, { target: { value: 'بان' } });
    fireEvent.submit(search.closest('form')!);
    fireEvent.click(await screen.findByRole('button', { name: /بانادول/ }));
    fireEvent.change(screen.getByLabelText('كمية بانادول'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'احسب التحمل' }));
    const confirm = (await screen.findByRole('button', {
      name: 'تأكيد الصرف',
    })) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('اسم المريض'), { target: { value: 'مريض' } });
    fireEvent.click(confirm);
    await screen.findByText('تم الصرف بفاتورة INV-7.');
    const [path, options] = api.mock.calls.at(-1)!;
    expect(path).toBe('/v1/pharmacy/insurance/sales');
    expect(options.body).toMatchObject({
      insurerId: 'i1',
      warehouseId: 'w1',
      accountId: 'a1',
      patientName: 'مريض',
      patientShare: '46',
      total: '230',
      picked: [{ itemId: 'm1', qty: '2', lotCode: 'G1' }],
      lines: [{ itemId: 'm1', qty: '2' }],
    });
  });
});
