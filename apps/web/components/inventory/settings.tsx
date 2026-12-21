'use client';

import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { messageFor } from '../../lib/errors';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { Alert, Loading, SelectField } from '../ui';
import { Confirm, useLoad } from './common';

interface Settings {
  costingMethod: 'weighted_average' | 'fifo';
  costingLockedAt: string | null;
  negativeStockPolicy: 'block' | 'allow_with_warning';
}

export function StockSettings() {
  const { access } = useSession();
  const manage = can(access, 'inventory.settings.manage');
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
      setFailed(messageFor(err));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  return (
    <section className="t-panel">
      <div className="t-panel-h">
        <h2 style={{ margin: 0, fontSize: 18 }}>إعدادات المخزون</h2>
      </div>
      {(failed ?? error) ? <Alert tone="bad" title={failed ?? error!} /> : null}
      {saved && !changed ? <Alert tone="info" title="حُفظت الإعدادات." /> : null}
      {!form ? (
        error ? null : (
          <Loading />
        )
      ) : (
        <div className="t-panel-b" style={{ display: 'grid', gap: 12, maxWidth: 420 }}>
          <SelectField
            label="طريقة التكلفة"
            value={form.costingMethod}
            disabled={!manage || !!form.costingLockedAt}
            onChange={(e) =>
              setForm({ ...form, costingMethod: e.target.value as Settings['costingMethod'] })
            }
          >
            <option value="weighted_average">المتوسط المرجّح</option>
            <option value="fifo">الوارد أولًا يصرف أولًا (FIFO)</option>
          </SelectField>
          {form.costingLockedAt ? (
            <span className="t-hint">طريقة التكلفة مقفلة منذ أول حركة مخزون.</span>
          ) : null}
          <SelectField
            label="المخزون السالب"
            value={form.negativeStockPolicy}
            disabled={!manage}
            onChange={(e) =>
              setForm({
                ...form,
                negativeStockPolicy: e.target.value as Settings['negativeStockPolicy'],
              })
            }
          >
            <option value="block">منع البيع بأكثر من الرصيد</option>
            <option value="allow_with_warning">السماح مع تنبيه</option>
          </SelectField>
          {manage ? (
            <div>
              <button
                type="button"
                className="t-btn t-btn-primary"
                disabled={!changed || busy}
                onClick={() => setConfirming(true)}
              >
                حفظ الإعدادات
              </button>
            </div>
          ) : null}
        </div>
      )}
      {confirming ? (
        <Confirm
          title="تغيير إعدادات المخزون"
          action="تأكيد الحفظ"
          busy={busy}
          onClose={() => setConfirming(false)}
          onConfirm={() => void save()}
        >
          تؤثر هذه الإعدادات على كل حركات المخزون القادمة، وطريقة التكلفة لا تتغير بعد أول حركة.
        </Confirm>
      ) : null}
    </section>
  );
}
