'use client';

import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { ITEMS, type Item } from '../sales/data';
import { Alert, SelectField } from '../ui';
import { R, useLive, useRun } from './data';

/** The service charge of a table's order: a service item, at its own price and tax. */
export function ServiceCharge() {
  const settings = useLive(
    () => api<{ serviceItemId: string | null }>(`${R}/settings`),
    'settings',
  );
  const items = useLive(() => api<Item[]>(ITEMS), 'items');
  const { busy, error, run } = useRun();
  if (!settings.data || !items.data) return null;
  const choices = items.data.filter(
    (i) => i.isStocked === false && i.isActive && i.salePrice !== null && i.saleTaxCodeId,
  );
  return (
    <section className="t-panel">
      <h2>{tr('رسم الخدمة')}</h2>
      {error ? <Alert tone="bad" title={error} /> : null}
      <SelectField
        label={tr('صنف رسم الخدمة (يُضاف لطلبات الصالة عند الإرسال)')}
        disabled={busy}
        value={settings.data.serviceItemId ?? ''}
        onChange={(e) =>
          void run(async () => {
            await api(`${R}/settings`, {
              method: 'PUT',
              body: { serviceItemId: e.target.value || null },
            });
            await settings.reload();
          })
        }
      >
        <option value="">{tr('بدون رسم خدمة')}</option>
        {choices.map((i) => (
          <option key={i.id} value={i.id}>
            {i.nameAr}
          </option>
        ))}
      </SelectField>
    </section>
  );
}
