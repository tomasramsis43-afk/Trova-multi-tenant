'use client';

import { add, div, mul, roundToCurrency, sub } from '@trova/money';
import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { today } from '../../lib/ledger';
import { MAINTENANCE_ERRORS } from '../../lib/messages/maintenance';
import { formatAmount } from '../../lib/format';
import { journeyOf, pricesWithTax } from '../../lib/journey';
import { can } from '../../lib/nav';
import { saleTax, type TaxCode } from '../journey/quick-item';
import { isExactAmount } from '../sales/amounts';
import { latin } from '../inventory/common';
import { DialogButtons, grid, Pending, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { FailureAlert, MNT, useMntAccess, useMntSave, type Order } from './data';

type ServiceItem = Named & { isStocked: boolean; sku?: string };

interface Named {
  id: string;
  nameAr: string;
  isActive: boolean;
}

/** A draft sales invoice to the customer: the parts used, and what is charged for the work. */
export function InvoiceDialog({
  order,
  onClose,
  onDone,
}: {
  order: Order;
  onClose: () => void;
  onDone: (invoiceId: string) => void;
}) {
  const { access } = useMntAccess();
  const currency = access.company.baseCurrency;
  const refs = useLoad(
    async () => {
      const [warehouses, listed, works, taxes, company] = await Promise.all([
        api<Named[]>('/v1/inventory/warehouses'),
        api<ServiceItem[]>('/v1/inventory/items?limit=200'),
        // The list stops at 200 and parts sort before it: ask for the starter's item by name.
        api<ServiceItem[]>('/v1/inventory/items?q=SVC-WORKS&limit=1'),
        api<(TaxCode & Named)[]>('/v1/sales/tax-codes'),
        can(access, 'company.settings.view')
          ? api<{ vatNumber: string | null }>('/v1/company').catch(() => null)
          : null,
      ]);
      const items = [...listed, ...works.filter((w) => !listed.some((i) => i.id === w.id))];
      const services = items.filter((i) => i.isActive && !i.isStocked);
      const live = warehouses.filter((w) => w.isActive);
      // Only a repair shop's: others may sell under several codes, so they choose.
      const shop = journeyOf(access.company.sector)?.kind === 'service';
      return {
        warehouses: live,
        services,
        taxes: taxes.filter((t) => t.isActive),
        // Picked for the person when there is no real choice; they can still change it.
        picks: {
          warehouse: shop && live.length === 1 ? live[0]!.id : '',
          service: shop
            ? (services.find((s) => s.sku === 'SVC-WORKS')?.id ??
              (services.length === 1 ? services[0]!.id : ''))
            : '',
          tax: shop && company ? (saleTax(taxes, Boolean(company.vatNumber)) ?? '') : '',
        },
      };
    },
    '',
    MAINTENANCE_ERRORS,
  );
  const used = new Map<string, { name: string; price: string; gross: boolean; qty: string }>();
  // Parts a contract includes are already paid for.
  const quote =
    order.quote && 'total' in order.quote && order.quote.status === 'approved' ? order.quote : null;
  // What the customer approved is billed as it stands, unless the person says otherwise.
  const [fromQuote, setFromQuote] = useState(true);
  const byQuote = Boolean(quote) && fromQuote;
  const covered = byQuote || order.contract?.includesParts === true;
  for (const l of covered ? [] : order.parts.flatMap((p) => p.lines)) {
    if (Number(l.qty) > Number(l.returnedQty)) {
      used.set(l.itemId, {
        name: l.nameAr,
        price: l.salePriceGross ?? l.salePrice ?? '',
        gross: l.salePriceGross != null,
        qty: add(used.get(l.itemId)?.qty ?? '0', sub(l.qty, l.returnedQty)),
      });
    }
  }
  const [date, setDate] = useState(today());
  const [pickedWarehouse, setWarehouse] = useState<string | null>(null);
  const [pickedItem, setItem] = useState<string | null>(null);
  const [pickedTax, setTax] = useState<string | null>(null);
  const warehouseId = pickedWarehouse ?? refs.data?.picks.warehouse ?? '';
  const itemId = pickedItem ?? refs.data?.picks.service ?? '';
  const taxCodeId = pickedTax ?? refs.data?.picks.tax ?? '';
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [labour, setLabour] = useState('');
  const { busy, failure, save } = useMntSave();

  // A repair centre names its price with the tax in it, as a shop does.
  const inclusive = pricesWithTax(access.company.sector);
  const priceOf = (id: string) => prices[id] ?? used.get(id)!.price;
  const priced = [...used.keys()].every((id) => priceOf(id) !== '' && !isNaN(Number(priceOf(id))));
  const labourOk = !labour || isExactAmount(labour, currency);
  const valid = byQuote
    ? Boolean(date && warehouseId && itemId && taxCodeId)
    : Boolean(
        date && warehouseId && itemId && taxCodeId && priced && labourOk && (used.size || labour),
      );

  // What the customer will be asked for, so it can be said before the invoice is made.
  const rate = refs.data?.taxes.find((t) => t.id === taxCodeId)?.rate;
  const amount = (price: string, qty: string, gross: boolean) => {
    const line = roundToCurrency(mul(price, qty), currency);
    if (gross) return line;
    return add(line, roundToCurrency(div(mul(line, rate!), '100', 6), currency));
  };
  const total =
    rate !== undefined &&
    [...used.keys()].every((id) => /^\d{1,12}(\.\d{1,6})?$/.test(priceOf(id))) &&
    labourOk &&
    (used.size || labour)
      ? add(
          '0',
          ...[...used].map(([id, p]) => amount(priceOf(id), p.qty, p.gross)),
          ...(labour ? [amount(labour, '1', inclusive)] : []),
        )
      : null;

  const submit = () =>
    save(async () => {
      const made = await api<{ id: string }>(`${MNT}/orders/${order.id}/invoice`, {
        method: 'POST',
        body: {
          date,
          warehouseId,
          itemId,
          taxCodeId,
          ...(byQuote ? { fromQuote: true } : {}),
          parts: [...used].map(([id, p]) => ({
            itemId: id,
            unitPrice: priceOf(id),
            ...(p.gross ? { priceIncludesTax: true } : {}),
          })),
          charges: labour
            ? [
                {
                  description: byQuote ? tr('أعمال إضافية') : tr('أجور الصيانة'),
                  amount: labour,
                  ...(inclusive ? { priceIncludesTax: true } : {}),
                },
              ]
            : [],
        },
      });
      onDone(made.id);
    });

  const pick = (label: string, value: string, set: (v: string) => void, rows: Named[]) => (
    <SelectField label={label} value={value} onChange={(e) => set(e.target.value)}>
      <option value="">{tr('اختر')}</option>
      {rows.map((r) => (
        <option key={r.id} value={r.id}>
          {r.nameAr}
        </option>
      ))}
    </SelectField>
  );

  return (
    <Dialog
      wide
      title={tr('فاتورة للعميل')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('إنشاء مسودة الفاتورة')}
          disabled={busy || !valid}
          onSave={() => void submit()}
        />
      }
    >
      <FailureAlert failure={failure} />
      {quote ? (
        <label className="t-row">
          <input
            type="checkbox"
            checked={fromQuote}
            onChange={(e) => setFromQuote(e.target.checked)}
          />
          {tr('فوترة حسب عرض السعر الموافق عليه ({total})', {
            total: `${formatAmount(quote.total)} ${currency}`,
          })}
        </label>
      ) : null}
      {byQuote &&
      order.parts.some((p) => p.lines.some((l) => Number(l.qty) > Number(l.returnedQty))) ? (
        <Alert
          tone="warn"
          title={tr(
            'القطع المصروفة لا تُضاف تلقائيًا عند الفوترة من العرض. ما زاد عن العرض أضفه في «أعمال إضافية».',
          )}
        />
      ) : null}
      {covered && !byQuote ? (
        <Alert tone="info" title={tr('قطع الغيار مشمولة في عقد الصيانة، فلا تُضاف للفاتورة.')} />
      ) : null}
      {!refs.data ? (
        <Pending error={refs.error} retry={refs.reload} />
      ) : (
        <div style={grid}>
          <Field
            label={tr('التاريخ')}
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
          {pick(tr('المستودع'), warehouseId, setWarehouse, refs.data.warehouses)}
          {pick(tr('صنف الخدمة'), itemId, setItem, refs.data.services)}
          {pick(tr('رمز الضريبة'), taxCodeId, setTax, refs.data.taxes)}
          {[...used].map(([id, p]) => (
            <Field
              key={id}
              label={
                p.gross
                  ? tr('سعر {name} (شامل الضريبة)', { name: p.name })
                  : tr('سعر {name}', { name: p.name })
              }
              inputMode="decimal"
              dir="ltr"
              value={priceOf(id)}
              onChange={(e) => setPrices((all) => ({ ...all, [id]: latin(e.target.value) }))}
            />
          ))}
          <Field
            label={
              byQuote
                ? tr('أعمال إضافية فوق العرض')
                : inclusive
                  ? tr('أجور الصيانة (شامل الضريبة)')
                  : tr('أجور الصيانة')
            }
            inputMode="decimal"
            dir="ltr"
            value={labour}
            error={labourOk ? null : tr('مبلغ غير صحيح')}
            onChange={(e) => setLabour(latin(e.target.value))}
          />
          {total !== null && !byQuote ? (
            <p style={{ margin: 0, gridColumn: '1 / -1' }}>
              <b>
                {tr('سيدفع العميل {total}', {
                  total: `${formatAmount(total)} ${currency}`,
                })}
              </b>
            </p>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}
