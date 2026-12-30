'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { messageFor } from '../../lib/errors';
import type { Loyalty } from '../../lib/pos/sale';
import type { PaymentMethod, PosConfig } from '../../lib/pos/config';
import type { PinRecord } from '../../lib/pos/pin';
import { fetchCatalog, loadCatalog, type Catalog } from '../../lib/pos/lots';
import { openShift, type Call, type DeviceForm } from '../../lib/pos/shift';
import { openPosStore, type PosStore } from '../../lib/pos/store';
import { Alert, Loading } from '../ui';
import { Cashier } from './cashier';
import { LockScreen, OpenShift, RegisterDevice } from './gates';
import { tr } from '../../lib/i18n';
import type { Interaction } from '../pharmacy/interactions';

interface Access {
  companyId: string;
  company: {
    legalName: string;
    tradeName: string | null;
    countryCode: string;
    baseCurrency: string;
  };
}

type View =
  | { kind: 'loading' }
  | { kind: 'signed-out' }
  | { kind: 'other-company' }
  | { kind: 'problem'; text: string }
  | { kind: 'register'; access: Access }
  | {
      kind: 'ready';
      config: PosConfig;
      catalog: Catalog;
      pin: PinRecord;
      hasShift: boolean;
      returns: boolean;
      restaurant: boolean;
      scalePrefix: string | null;
      loyalty: Loyalty | null;
      pharmacyRx: boolean;
      interactions: Interaction[];
      methods: PaymentMethod[];
    };

/** Older than this, the cashier is told the prices may have changed. */
const STALE_MS = 24 * 60 * 60 * 1000;

export function PosApp({ store: given, call = api as Call }: { store?: PosStore; call?: Call }) {
  const [store, setStore] = useState<PosStore | null>(given ?? null);
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [unlocked, setUnlocked] = useState(false);
  /** From `/pos?order=`: waits for the PIN and the shift, then is opened once. */
  const [wanted, setWanted] = useState<string | null>(null);

  useEffect(() => {
    // In an effect: after a move inside the app the address is only current by now.
    setWanted(new URLSearchParams(window.location.search).get('order'));
  }, []);
  const opened = useCallback(() => {
    setWanted(null);
    // A reload must not open it again.
    window.history.replaceState(window.history.state, '', window.location.pathname);
  }, []);

  useEffect(() => {
    if (given) return;
    openPosStore().then(setStore, () =>
      setView({
        kind: 'problem',
        text: tr('هذا المتصفح لا يسمح بالتخزين المحلي المطلوب للكاشير.'),
      }),
    );
    // Ask the browser not to clear unsynced sales when it runs short of space.
    void navigator.storage?.persist?.();
  }, [given]);

  const load = useCallback(async () => {
    if (!store) return;
    let access: Access | null = null;
    let signedOut = false;
    let failure = '';
    try {
      access = (await call<{ access: Access | null }>('/v1/me/access')).access;
    } catch (err) {
      signedOut = err instanceof ApiError && err.status === 401;
      failure = messageFor(err);
    }
    const [device, stored, pin] = await Promise.all([
      store.loadDevice(),
      store.getMeta<PosConfig>('config'),
      store.getMeta<PinRecord>('pin'),
    ]);
    let saved = stored;
    if (!device || !saved || !pin) {
      if (access) return setView({ kind: 'register', access });
      return setView(signedOut ? { kind: 'signed-out' } : { kind: 'problem', text: failure });
    }
    // Sales and prices belong to one company; never sell them under another.
    if (access && access.companyId !== saved.companyId) return setView({ kind: 'other-company' });
    if (access) {
      try {
        await fetchCatalog(store, call);
      } catch {
        /* the copy on the device still works */
      }
    }
    if (access) {
      try {
        const state = await call<{
          acceptsReturns?: boolean;
          restaurantOrders?: boolean;
          scalePrefix?: string;
          loyalty?: Loyalty;
          pharmacyRx?: boolean;
          interactions?: Interaction[];
          vatNumber?: string | null;
          logo?: string | null;
          taxQr?: boolean;
          legalName?: string;
          paymentMethods?: PaymentMethod[];
        }>(`/v1/pos/devices/${device.deviceId}/state`);
        await store.setMeta('acceptsReturns', state.acceptsReturns === true);
        // Only a server that says so takes an order on a sale.
        await store.setMeta('restaurantOrders', state.restaurantOrders === true);
        await store.setMeta('scalePrefix', state.scalePrefix ?? null);
        await store.setMeta('loyalty', state.loyalty ?? null);
        await store.setMeta('pharmacyRx', state.pharmacyRx === true);
        // Its presence also says the server takes a patient's phone on a sale.
        await store.setMeta('interactions', state.interactions ?? null);
        // An older server sends no list, and would refuse a sale that names a method.
        await store.setMeta('paymentMethods', state.paymentMethods ?? []);
        if (state.vatNumber !== undefined) {
          saved = {
            ...saved,
            vatNumber: state.vatNumber,
            logo: state.logo ?? null,
            taxQr: state.taxQr === true,
            legalName: state.legalName,
          };
          await store.setMeta('config', saved);
        }
      } catch {
        /* what was learned last time still holds */
      }
    }
    setView({
      kind: 'ready',
      config: saved,
      pin,
      catalog: await loadCatalog(store),
      hasShift: device.shiftId !== null,
      returns: (await store.getMeta<boolean>('acceptsReturns')) ?? false,
      restaurant: (await store.getMeta<boolean>('restaurantOrders')) ?? false,
      scalePrefix: (await store.getMeta<string | null>('scalePrefix')) ?? null,
      loyalty: (await store.getMeta<Loyalty | null>('loyalty')) ?? null,
      methods: (await store.getMeta<PaymentMethod[]>('paymentMethods')) ?? [],
      pharmacyRx: (await store.getMeta<boolean>('pharmacyRx')) ?? false,
      interactions: (await store.getMeta<Interaction[] | null>('interactions')) ?? [],
    });
  }, [store, call]);

  useEffect(() => {
    void load();
  }, [load]);

  const refreshCatalog = useCallback(async () => {
    try {
      const catalog = await fetchCatalog(store!, call);
      setView((v) => (v.kind === 'ready' ? { ...v, catalog } : v));
      return true;
    } catch {
      return false;
    }
  }, [store, call]);

  const onRegistered = async (access: Access, form: DeviceForm) => {
    await store!.setMeta('config', {
      companyId: access.companyId,
      companyName: access.company.tradeName ?? access.company.legalName,
      currency: access.company.baseCurrency,
      countryCode: access.company.countryCode,
      deviceName: form.name.trim(),
      deviceCode: form.code.trim(),
    } satisfies PosConfig);
    setUnlocked(true);
    await load();
  };

  const notice = (title: string, body: string, link?: [string, string]) => (
    <main className="t-auth">
      <section className="t-auth-card">
        <Alert tone="warn" title={title}>
          {body}
        </Alert>
        {link ? (
          <Link className="t-btn t-btn-primary t-btn-lg" href={link[0]}>
            {link[1]}
          </Link>
        ) : null}
        <button type="button" className="t-btn t-btn-secondary" onClick={() => void load()}>
          {tr('إعادة المحاولة')}
        </button>
      </section>
    </main>
  );

  switch (view.kind) {
    case 'loading':
      return <Loading label={tr('جارٍ فتح الكاشير')} />;
    case 'signed-out':
      return notice(tr('سجّل الدخول أولًا.'), tr('تحتاج حسابًا بصلاحية إدارة أجهزة البيع.'), [
        '/login?next=/pos',
        tr('تسجيل الدخول'),
      ]);
    case 'other-company':
      return notice(
        tr('هذا الجهاز مسجل لشركة أخرى.'),
        tr('بدّل إلى الشركة التي سُجل لها الجهاز ثم أعد المحاولة.'),
        ['/', tr('العودة للبرنامج')],
      );
    case 'problem':
      return notice(tr('تعذّر فتح الكاشير.'), view.text);
    case 'register':
      return (
        <RegisterDevice
          store={store!}
          call={call}
          onDone={(form) => onRegistered(view.access, form)}
        />
      );
    case 'ready':
      if (!unlocked) return <LockScreen pin={view.pin} onUnlock={() => setUnlocked(true)} />;
      if (!view.hasShift) {
        return (
          <OpenShift
            note={tr('فتح الوردية يحتاج إنترنت.')}
            onOpen={async (cash) => {
              await openShift(store!, call, cash);
              await load();
            }}
          />
        );
      }
      return (
        <>
          {Date.now() - view.catalog.at > STALE_MS ? (
            <p className="pos-message" role="status">
              {tr(
                'الأسعار على الجهاز لم تتحدث منذ أكثر من 24 ساعة. اتصل بالإنترنت ثم أعد فتح الشاشة.',
              )}
            </p>
          ) : null}
          <Cashier
            store={store!}
            call={call}
            catalog={view.catalog.items}
            catalogSince={view.catalog.since}
            config={view.config}
            returns={view.returns}
            restaurant={view.restaurant}
            scalePrefix={view.scalePrefix}
            loyalty={view.loyalty}
            pharmacyRx={view.pharmacyRx}
            interactions={view.interactions}
            openOrder={wanted}
            onOrderOpened={opened}
            methods={view.methods}
            onRefresh={refreshCatalog}
            onShiftClosed={() => void load()}
            onLock={() => setUnlocked(false)}
          />
        </>
      );
  }
}
