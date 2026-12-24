'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { StarterButton } from '../journey/starter-button';
import type { Item, TaxCode, Warehouse } from '../sales/data';
import { Field, SelectField } from '../ui';
import type { Target } from './billing-data';
import { tr } from '../../lib/i18n';

/**
 * The date of a project invoice, and the accountant's choices behind it. Those are closed while
 * the company's own defaults cover them.
 */
export function ClaimOptions({
  target,
  onChange,
  warehouses,
  taxes,
  services,
  missing,
  bare,
  vatRegistered,
  onSetUp,
}: {
  target: Target;
  onChange: (patch: Partial<Target>) => void;
  warehouses: Warehouse[];
  taxes: TaxCode[];
  services: Item[];
  missing: boolean;
  /** Something the starter can make does not exist, rather than waiting to be picked. */
  bare: boolean;
  vatRegistered: boolean;
  onSetUp: () => void;
}) {
  // Opens by itself only when something is missing, and is never closed for the user.
  const [open, setOpen] = useState(missing);
  useEffect(() => {
    if (missing) setOpen(true);
  }, [missing]);
  return (
    <section className="t-panel">
      <div className="t-panel-b t-stack">
        <Field
          label={tr('تاريخ الفاتورة')}
          type="date"
          value={target.date}
          onChange={(e) => onChange({ date: e.target.value })}
        />
        {!vatRegistered ? (
          <p className="t-slim" role="status">
            <span>{tr('لا تُحسب ضريبة لأنه لا يوجد رقم ضريبي للشركة.')}</span>
            <Link href="/settings/company">{tr('أضف الرقم الضريبي')}</Link>
          </p>
        ) : null}
        {missing ? (
          <>
            <p className="t-muted" role="status">
              {tr('ينقص إعداد لإصدار الفاتورة. اختره من خيارات المحاسب.')}
            </p>
            {bare ? <StarterButton onDone={onSetUp} /> : null}
          </>
        ) : null}
        <details
          className="t-disclosure"
          open={open}
          onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
        >
          <summary>{tr('خيارات المحاسب')}</summary>
          <div className="t-line-fields">
            <SelectField
              label={tr('المستودع')}
              value={target.warehouseId}
              onChange={(e) => onChange({ warehouseId: e.target.value })}
            >
              <option value="">{tr('اختر')}</option>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.nameAr}
                </option>
              ))}
            </SelectField>
            <SelectField
              label={tr('صنف الخدمة')}
              value={target.itemId}
              onChange={(e) => onChange({ itemId: e.target.value })}
            >
              <option value="">{tr('اختر')}</option>
              {services.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.nameAr}
                </option>
              ))}
            </SelectField>
            <SelectField
              label={tr('رمز الضريبة')}
              value={target.taxCodeId}
              onChange={(e) => onChange({ taxCodeId: e.target.value })}
            >
              <option value="">{tr('اختر')}</option>
              {taxes.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.code}
                </option>
              ))}
            </SelectField>
          </div>
          <p className="t-muted">
            {tr(
              'الضريبة تُحسب على كامل قيمة المستخلص، والمحتجز والدفعة المقدمة يغيّران المتبقي فقط. راجع المعالجة الضريبية مع المحاسب.',
            )}
          </p>
        </details>
      </div>
    </section>
  );
}
