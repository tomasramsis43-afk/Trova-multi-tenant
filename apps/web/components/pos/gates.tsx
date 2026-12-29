'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { ApiError } from '../../lib/api';
import { messageFor } from '../../lib/errors';
import { hashPin, verifyPin, type PinRecord } from '../../lib/pos/pin';
import { parseAmount } from '../../lib/pos/amount';
import { registerDevice, type Call, type DeviceForm } from '../../lib/pos/shift';
import type { PosStore } from '../../lib/pos/store';
import { Field, SelectField, SubmitButton } from '../ui';
import { tr } from '../../lib/i18n';

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="t-auth">
      <section className="t-auth-card">
        <h1 style={{ margin: 0, fontSize: 20 }}>{title}</h1>
        {children}
      </section>
    </main>
  );
}

export function LockScreen({ pin, onUnlock }: { pin: PinRecord; onUnlock: () => void }) {
  const [value, setValue] = useState('');
  const [wrong, setWrong] = useState(0);
  const [wait, setWait] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (wait) return;
    if (await verifyPin(value, pin)) return onUnlock();
    setValue('');
    setWrong((w) => w + 1);
    // Slow down guessing at the counter: after five misses, pause for 30 seconds.
    if ((wrong + 1) % 5 === 0) {
      setWait(true);
      window.setTimeout(() => setWait(false), 30_000);
    }
  }

  return (
    <Card title={tr('الكاشير مقفل')}>
      <form onSubmit={submit}>
        <Field
          label={tr('رمز PIN')}
          type="password"
          inputMode="numeric"
          autoComplete="off"
          autoFocus
          maxLength={6}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          error={
            wait ? tr('محاولات كثيرة. انتظر نصف دقيقة.') : wrong ? tr('رمز PIN غير صحيح') : null
          }
        />
        <SubmitButton busy={wait}>{tr('فتح')}</SubmitButton>
      </form>
    </Card>
  );
}

export function OpenShift({
  onOpen,
  note,
}: {
  onOpen: (cash: string) => Promise<void>;
  note?: string;
}) {
  const [cash, setCash] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const value = parseAmount(cash);
    if (value === null) return setError(tr('اكتب المبلغ الموجود في الصندوق، مثل 500'));
    setBusy(true);
    setError('');
    try {
      await onOpen(value);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title={tr('فتح وردية')}>
      {note ? <p className="t-hint">{note}</p> : null}
      <form onSubmit={submit}>
        <Field
          label={tr('رصيد الصندوق عند الفتح')}
          inputMode="decimal"
          autoFocus
          value={cash}
          onChange={(e) => setCash(e.target.value)}
          error={error}
        />
        <SubmitButton busy={busy}>{tr('فتح الوردية')}</SubmitButton>
      </form>
    </Card>
  );
}

interface Option {
  id: string;
  label: string;
  code?: string;
}

interface Lists {
  warehouses: Option[];
  accounts: Option[];
  customers: Option[];
}

type DrawerAccount = {
  id: string;
  code: string;
  nameAr: string;
  isActive: boolean;
  type: string;
  isPostable: boolean;
  controlKind: string | null;
};

/** The accounts a drawer may be, for users without the chart of accounts too. */
async function drawerAccounts(call: Call): Promise<DrawerAccount[]> {
  try {
    const found = await call<{ accounts: DrawerAccount[] }>('/v1/pos/devices/options');
    if (Array.isArray(found.accounts)) return found.accounts;
  } catch {
    // A server that has not been redeployed yet: the chart it came from.
  }
  return call<DrawerAccount[]>('/v1/accounting/accounts');
}

async function loadLists(call: Call): Promise<Lists> {
  type Named = { id: string; code: string; nameAr: string; isActive: boolean };
  const [warehouses, accounts, customers] = await Promise.all([
    call<Named[]>('/v1/inventory/warehouses'),
    drawerAccounts(call),
    call<(Named & { creditLimit: string | null })[]>('/v1/sales/customers?limit=200'),
  ]);
  const option = (r: Named) => ({ id: r.id, label: `${r.code} ${r.nameAr}`, code: r.code });
  return {
    warehouses: warehouses.filter((w) => w.isActive).map(option),
    accounts: accounts
      .filter((a) => a.isActive && a.isPostable && !a.controlKind && a.type === 'asset')
      .map(option),
    // Cash sales go to a walk-in customer without a credit limit; the server insists.
    customers: customers.filter((c) => c.isActive && !c.creditLimit).map(option),
  };
}

export function RegisterDevice({
  store,
  call,
  onDone,
}: {
  store: PosStore;
  call: Call;
  onDone: (form: DeviceForm) => Promise<void>;
}) {
  const [lists, setLists] = useState<Lists | null>(null);
  const [form, setForm] = useState<DeviceForm>({
    code: 'POS01',
    name: tr('الكاشير'),
    warehouseId: '',
    cashAccountId: '',
    customerId: '',
  });
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    loadLists(call).then(
      (l) => {
        setLists(l);
        setForm((f) => ({
          ...f,
          warehouseId: l.warehouses[0]?.id ?? '',
          // The cash drawer and the walk-in customer the books start with, when there.
          cashAccountId: (l.accounts.find((a) => a.code === '1101') ?? l.accounts[0])?.id ?? '',
          customerId: (l.customers.find((c) => c.code === 'CASH') ?? l.customers[0])?.id ?? '',
        }));
      },
      (err) =>
        setError(
          // A cashier on a new device: say who can do this step, not only that they cannot.
          err instanceof ApiError && err.code === 'PERMISSION_DENIED'
            ? tr(
                'هذا الجهاز لم يُسجل بعد. يدخل المدير بحسابه عليه ويفتح الكاشير ويسجله مرة واحدة، ثم تدخل أنت.',
              )
            : messageFor(err),
        ),
    );
  }, [call]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!/^\d{4,6}$/.test(pin)) return setError(tr('رمز PIN من 4 إلى 6 أرقام'));
    if (!form.name.trim() || !form.warehouseId || !form.cashAccountId || !form.customerId) {
      return setError(
        tr('أكمل كل الحقول. تحتاج إلى مستودع وحساب صندوق وعميل نقدي بدون حد ائتماني.'),
      );
    }
    setBusy(true);
    setError('');
    try {
      await store.setMeta('pin', await hashPin(pin));
      await registerDevice(store, call, form);
      await onDone(form);
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
    }
  }

  const set = (key: keyof DeviceForm) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));
  const select = (label: string, key: keyof DeviceForm, options: Option[]) => (
    <SelectField label={label} value={form[key]} onChange={set(key)}>
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.label}
        </option>
      ))}
    </SelectField>
  );

  return (
    <Card title={tr('تسجيل هذا الجهاز كنقطة بيع')}>
      {lists ? (
        <form onSubmit={submit}>
          <Field label={tr('رمز الجهاز')} value={form.code} onChange={set('code')} maxLength={12} />
          <Field label={tr('اسم الجهاز')} value={form.name} onChange={set('name')} autoFocus />
          {select(tr('المستودع'), 'warehouseId', lists.warehouses)}
          {select(tr('حساب الصندوق'), 'cashAccountId', lists.accounts)}
          {select(tr('العميل النقدي'), 'customerId', lists.customers)}
          <Field
            label={tr('رمز PIN للكاشير')}
            type="password"
            inputMode="numeric"
            autoComplete="new-password"
            maxLength={6}
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            hint={tr('يقفل الشاشة على هذا الجهاز فقط.')}
          />
          {error ? <p className="t-error">{error}</p> : null}
          <SubmitButton busy={busy}>{tr('تسجيل الجهاز')}</SubmitButton>
        </form>
      ) : (
        <>
          <p className={error ? 't-error' : 't-hint'}>{error || tr('جارٍ تحميل البيانات')}</p>
          {error ? (
            <a className="t-btn t-btn-secondary" href="/">
              {tr('العودة للبرنامج')}
            </a>
          ) : null}
        </>
      )}
    </Card>
  );
}
