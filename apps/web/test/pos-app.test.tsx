import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { PosApp } from '../components/pos/pos-app';
import { ApiError } from '../lib/api';
import { generateDeviceKeys } from '../lib/pos/device';
import { hashPin } from '../lib/pos/pin';
import type { Call } from '../lib/pos/shift';
import { openPosStore, type PosStore } from '../lib/pos/store';

const offline = (async () => {
  throw new ApiError(0, 'NETWORK_ERROR');
}) as Call;

const access = (companyId: string) => ({
  access: {
    companyId,
    company: { legalName: 'متجر', tradeName: null, countryCode: 'SA', baseCurrency: 'SAR' },
    isOwner: true,
    permissions: [],
    modules: ['pos'],
  },
});

let n = 0;
async function registered(): Promise<PosStore> {
  const store = await openPosStore(`app-${++n}`);
  await store.saveDevice({
    deviceId: '33333333-3333-4333-8333-333333333333',
    keys: await generateDeviceKeys(),
    chain: { seq: 0, hash: '' },
    shiftId: '44444444-4444-4444-8444-444444444444',
    reservedTo: 500,
    blockSize: 500,
  });
  await store.setMeta('config', {
    companyId: 'mine',
    companyName: 'متجر',
    currency: 'SAR',
    countryCode: 'SA',
    deviceName: 'الكاشير 1',
    deviceCode: 'POS01',
  });
  await store.setMeta('catalog', []);
  await store.setMeta('pin', await hashPin('4821'));
  return store;
}
const enterPin = (pin: string) => {
  fireEvent.change(screen.getByLabelText('رمز PIN'), { target: { value: pin } });
  fireEvent.click(screen.getByRole('button', { name: 'فتح' }));
};

afterEach(cleanup);

describe('PosApp', () => {
  it('starts locked and opens offline with the right PIN only', async () => {
    render(<PosApp store={await registered()} call={offline} />);
    await screen.findByLabelText('رمز PIN');
    enterPin('0000');
    await screen.findByText('رمز PIN غير صحيح');
    enterPin('4821');
    await screen.findByRole('searchbox');
  });

  it('will not sell for a different company than the device was registered to', async () => {
    const call = (async () => access('another')) as Call;
    render(<PosApp store={await registered()} call={call} />);
    await screen.findByText(/هذا الجهاز مسجل لشركة أخرى/);
    expect(screen.queryByLabelText('رمز PIN')).toBeNull();
  });

  it('asks to sign in when nothing is registered and the visit is signed out', async () => {
    const call = (async () => {
      throw new ApiError(401, 'NOT_SIGNED_IN');
    }) as Call;
    render(<PosApp store={await openPosStore(`app-${++n}`)} call={call} />);
    await screen.findByRole('link', { name: 'تسجيل الدخول' });
  });

  it('shows the registration form to a signed-in manager on a new device', async () => {
    const call = (async (path: string) => {
      if (path === '/v1/me/access') return access('mine');
      return [];
    }) as Call;
    render(<PosApp store={await openPosStore(`app-${++n}`)} call={call} />);
    await waitFor(() => screen.getByRole('button', { name: 'تسجيل الجهاز' }));
  });

  it('offers returns only once the server says it takes them, and remembers it offline', async () => {
    const store = await registered();
    const open = async (call: Call) => {
      cleanup();
      render(<PosApp store={store} call={call} />);
      await screen.findByLabelText('رمز PIN');
      enterPin('4821');
      await screen.findByRole('searchbox');
      return screen.queryByRole('button', { name: 'مرتجع' });
    };
    const server = (state: object) =>
      (async (path: string) => {
        if (path === '/v1/me/access') return access('mine');
        return path.endsWith('/state') ? state : [];
      }) as Call;
    expect(await open(server({ lastSeq: 0 }))).toBeNull();
    expect(await open(server({ acceptsReturns: true, vatNumber: '3001' }))).not.toBeNull();
    expect(await open(offline)).not.toBeNull();
    expect(await store.getMeta('config')).toMatchObject({ deviceCode: 'POS01', vatNumber: '3001' });
  });
});
