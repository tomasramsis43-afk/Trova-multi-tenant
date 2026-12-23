'use client';

import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { canCompany } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { Alert, Loading, SelectField } from '../ui';
import { Confirm, useLoad, inventoryMessage } from './common';
import { tr } from '../../lib/i18n';

interface Settings {
  costingMethod: 'weighted_average' | 'fifo';
  costingLockedAt: string | null;
  negativeStockPolicy: 'block' | 'allow_with_warning';
}

export function StockSettings() {
  const { access } = useSession();
  const manage = canCompany(access, 'inventory.settings.manage');
  const { data, error, reload } = useLoad<Settings>('/v1/inventory/settings');
  const [form, setForm] = useState<Settings | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => setForm(data), [data]);

  const changed =
    !!form &&
    !!data &&
    (form.costingMethod !== data.costingMethod ||
      form.negativeStockPolicy !== data.negativeStockPolicy);

  async function save() {
    setBusy(true);
    setFailed(null);
    try {
      await api('/v1/inventory/settings', {
        method: 'PATCH',
        body: {
          ...(form!.costingMethod !== data!.costingMethod
            ? { costingMethod: form!.costingMethod }
            : {}),
          ...(form!.negativeStockPolicy !== data!.negativeStockPolicy
            ? { negativeStockPolicy: form!.negativeStockPolicy }
            : {}),
        },
      });
      setSaved(true);
      await reload();
    } catch (err) {
      setFailed(inventoryMessage(err));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  return (
    <section className="t-panel">
      <div className="t-panel-h">
        <h2 style={{ margin: 0, fontSize: 18 }}>{tr('إعدادات المخزون')}</h2>
      </div>
      {(failed ?? error) ? <Alert tone="bad" title={failed ?? error!} /> : null}
      {saved && !changed ? <Alert tone="info" title={tr('حُفظت الإعدادات.')} /> : null}
      {!form ? (
        error ? null : (
          <Loading />
        )
      ) : (
        <div className="t-panel-b" style={{ display: 'grid', gap: 12, maxWidth: 420 }}>
          <SelectField
            label={tr('طريقة التكلفة')}
            value={form.costingMethod}
            disabled={!manage || !!form.costingLockedAt}
            onChange={(e) =>
              setForm({ ...form, costingMethod: e.target.value as Settings['costingMethod'] })
            }
          >
            <option value="weighted_average">{tr('المتوسط المرجّح')}</option>
            <option value="fifo">{tr('الوارد أولًا يصرف أولًا (FIFO)')}</option>
          </SelectField>
          {form.costingLockedAt ? (
            <span className="t-hint">{tr('طريقة التكلفة مقفلة منذ أول حركة مخزون.')}</span>
          ) : null}
          <SelectField
            label={tr('المخزون السالب')}
            value={form.negativeStockPolicy}
            disabled={!manage}
            onChange={(e) =>
              setForm({
                ...form,
                negativeStockPolicy: e.target.value as Settings['negativeStockPolicy'],
              })
            }
          >
            <option value="block">{tr('منع البيع بأكثر من الرصيد')}</option>
            <option value="allow_with_warning">{tr('السماح مع تنبيه')}</option>
          </SelectField>
          {manage ? (
            <div>
              <button
                type="button"
                className="t-btn t-btn-primary"
                disabled={!changed || busy}
                onClick={() => setConfirming(true)}
              >
                {tr('حفظ الإعدادات')}
              </button>
            </div>
          ) : null}
        </div>
      )}
      {confirming ? (
        <Confirm
          title={tr('تغيير إعدادات المخزون')}
          action={tr('تأكيد الحفظ')}
          busy={busy}
          onClose={() => setConfirming(false)}
          onConfirm={() => void save()}
        >
          {tr(
            'تؤثر هذه الإعدادات على كل حركات المخزون القادمة، وطريقة التكلفة لا تتغير بعد أول حركة.',
          )}
        </Confirm>
      ) : null}
    </section>
  );
}
