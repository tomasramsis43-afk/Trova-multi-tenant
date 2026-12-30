'use client';

import { useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { latin } from '../sales/common';
import { Alert, Field, SelectField } from '../ui';
import { R, useLive, useRun, type Driver, type Zone } from './data';

interface TaxCode {
  id: string;
  rate: string;
  category: string;
  isActive: boolean;
}

const isMoney = (v: string) => /^\d{1,9}(\.\d{1,2})?$/.test(v);

/**
 * Where the branch delivers and who carries it. A zone's fee is a service item of its own,
 * priced as the customer pays it, so the till bills it like any line.
 */
export function DeliverySetup({ branchId }: { branchId: string }) {
  const zones = useLive(() => api<Zone[]>(`${R}/delivery-zones?branchId=${branchId}`), branchId);
  const drivers = useLive(() => api<Driver[]>(`${R}/drivers?branchId=${branchId}`), branchId);
  const taxes = useLive(() => api<TaxCode[]>('/v1/sales/tax-codes'), 'taxes');
  const { busy, error, run } = useRun();
  const [zone, setZone] = useState({ name: '', fee: '', taxId: '' });
  const [driver, setDriver] = useState({ name: '', phone: '' });
  const live = taxes.data?.filter((t) => t.isActive) ?? [];
  const taxId =
    zone.taxId || (live.find((t) => t.category === 'S' && Number(t.rate) > 0) ?? live[0])?.id || '';
  const fee = latin(zone.fee);
  const zoneReady = zone.name.trim() !== '' && (fee === '' || (isMoney(fee) && !!taxId));

  const addZone = (e: FormEvent) => {
    e.preventDefault();
    if (!zoneReady) return;
    void run(async () => {
      const name = zone.name.trim();
      let itemId: string | null = null;
      if (fee !== '' && Number(fee) > 0) {
        const item = await api<{ id: string }>('/v1/inventory/items', {
          method: 'POST',
          body: {
            sku: `DLV-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
            nameAr: tr('رسوم توصيل: {name}', { name }),
            nameEn: `Delivery fee: ${name}`,
            baseUnit: tr('قطعة'),
            isStocked: false,
            salePriceGross: fee,
            saleTaxCodeId: taxId,
          },
        });
        itemId = item.id;
      }
      await api(`${R}/delivery-zones`, { method: 'POST', body: { branchId, name, itemId } });
      setZone({ name: '', fee: '', taxId: zone.taxId });
      await zones.reload();
    });
  };

  const addDriver = (e: FormEvent) => {
    e.preventDefault();
    if (!driver.name.trim()) return;
    void run(async () => {
      await api(`${R}/drivers`, {
        method: 'POST',
        body: {
          branchId,
          name: driver.name.trim(),
          ...(driver.phone.trim() ? { phone: latin(driver.phone) } : {}),
        },
      });
      setDriver({ name: '', phone: '' });
      await drivers.reload();
    });
  };

  const toggle = (path: string, id: string, isActive: boolean, reload: () => Promise<void>) =>
    void run(async () => {
      await api(`${R}/${path}/${id}`, { method: 'PATCH', body: { isActive } });
      await reload();
    });

  const failed = zones.error ?? drivers.error;
  return (
    <div className="rs-cols">
      <section className="t-panel" aria-label={tr('مناطق التوصيل')}>
        <h2>{tr('مناطق التوصيل')}</h2>
        {failed || error ? <Alert tone="bad" title={(error ?? failed)!} /> : null}
        {zones.data?.map((z) => (
          <div className="t-row" key={z.id}>
            <span>{z.name}</span>
            <span className="t-muted">{z.fee ?? tr('بدون رسوم')}</span>
            <button
              type="button"
              className="t-btn t-btn-ghost t-push"
              disabled={busy}
              onClick={() => toggle('delivery-zones', z.id, !z.isActive, zones.reload)}
            >
              {z.isActive ? tr('إيقاف') : tr('تفعيل')}
            </button>
          </div>
        ))}
        <form className="t-row" onSubmit={addZone}>
          <Field
            label={tr('اسم المنطقة')}
            maxLength={80}
            value={zone.name}
            onChange={(e) => setZone((z) => ({ ...z, name: e.target.value }))}
          />
          <Field
            label={tr('رسوم التوصيل شاملة الضريبة')}
            inputMode="decimal"
            value={zone.fee}
            onChange={(e) => setZone((z) => ({ ...z, fee: e.target.value }))}
          />
          {live.length > 1 ? (
            <SelectField
              label={tr('الضريبة')}
              value={taxId}
              onChange={(e) => setZone((z) => ({ ...z, taxId: e.target.value }))}
            >
              {live.map((t) => (
                <option key={t.id} value={t.id}>{`${t.category} ${t.rate}%`}</option>
              ))}
            </SelectField>
          ) : null}
          <button type="submit" className="t-btn t-btn-primary" disabled={!zoneReady || busy}>
            {tr('إضافة منطقة')}
          </button>
        </form>
      </section>
      <section className="t-panel" aria-label={tr('السائقون')}>
        <h2>{tr('السائقون')}</h2>
        {drivers.data?.map((d) => (
          <div className="t-row" key={d.id}>
            <span>{d.name}</span>
            <span className="t-muted" dir="ltr">
              {d.phone ?? ''}
            </span>
            <button
              type="button"
              className="t-btn t-btn-ghost t-push"
              disabled={busy}
              onClick={() => toggle('drivers', d.id, !d.isActive, drivers.reload)}
            >
              {d.isActive ? tr('إيقاف') : tr('تفعيل')}
            </button>
          </div>
        ))}
        <form className="t-row" onSubmit={addDriver}>
          <Field
            label={tr('اسم السائق')}
            maxLength={80}
            value={driver.name}
            onChange={(e) => setDriver((d) => ({ ...d, name: e.target.value }))}
          />
          <Field
            label={tr('الجوال')}
            dir="ltr"
            inputMode="tel"
            maxLength={40}
            value={driver.phone}
            onChange={(e) => setDriver((d) => ({ ...d, phone: e.target.value }))}
          />
          <button
            type="submit"
            className="t-btn t-btn-primary"
            disabled={!driver.name.trim() || busy}
          >
            {tr('إضافة سائق')}
          </button>
        </form>
      </section>
    </div>
  );
}
