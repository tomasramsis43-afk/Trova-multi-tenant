'use client';

import { compare } from '@trova/money';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { MONEY } from '../../../../components/sales/amounts';
import {
  ConfirmDialog,
  latin,
  Messages,
  useAction,
  useLoad,
  useMoney,
} from '../../../../components/sales/common';
import {
  SHOP,
  type DeliveryMethod,
  type Settings,
  type SettingsReply,
} from '../../../../components/shop-admin/data';
import { Coupons } from '../../../../components/shop-admin/coupons';
import { MethodDialog } from '../../../../components/shop-admin/method-dialog';
import { Check, TextArea } from '../../../../components/site-admin/fields';
import { Alert, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { tr } from '../../../../lib/i18n';

export default function ShopSettingsPage() {
  const loaded = useLoad(() => api<SettingsReply>(`${SHOP}/settings`), 'shop-settings');
  if (!loaded.data) {
    return loaded.error ? <Alert tone="bad" title={loaded.error} /> : <Loading />;
  }
  return <SettingsForm data={loaded.data} reload={loaded.reload} />;
}

function toForm(s: Settings | null, warehouseId: string) {
  return {
    isOpen: s?.isOpen ?? false,
    warehouseId: s?.warehouseId ?? warehouseId,
    cod: s?.cod ?? true,
    bankTransfer: s?.bankTransfer ?? false,
    bankDetails: s?.bankDetails ?? '',
    minOrder: s?.minOrder ?? '',
    note: s?.note ?? '',
    priceListId: s?.priceListId ?? '',
  };
}

function SettingsForm({ data, reload }: { data: SettingsReply; reload: () => void }) {
  const { access } = useSession();
  const { money, currency } = useMoney();
  const manage = can(access, 'shop.settings.manage');
  const [form, setForm] = useState(() => toForm(data.settings, data.warehouses[0]?.id ?? ''));
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const { busy, error, notice, run } = useAction();
  const [editing, setEditing] = useState<{ method: DeliveryMethod | null } | null>(null);
  const [removing, setRemoving] = useState<DeliveryMethod | null>(null);
  const methods = [...data.methods].sort((a, b) => a.position - b.position);

  const minOk = !form.minOrder || MONEY.test(form.minOrder);
  const paymentOk = form.cod || form.bankTransfer;
  const bankOk = !form.bankTransfer || Boolean(form.bankDetails.trim());
  const valid = Boolean(form.warehouseId) && minOk && bankOk && (!form.isOpen || paymentOk);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    await run(async () => {
      await api(`${SHOP}/settings`, {
        method: 'PUT',
        body: {
          isOpen: form.isOpen,
          warehouseId: form.warehouseId,
          cod: form.cod,
          bankTransfer: form.bankTransfer,
          bankDetails: form.bankDetails.trim() || null,
          minOrder: form.minOrder || null,
          note: form.note.trim() || null,
          priceListId: form.priceListId || null,
        },
      });
      reload();
      return tr('حُفظت إعدادات المتجر.');
    });
  }

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('إعدادات المتجر')}</h1>
          <p>{tr('فتح المتجر والدفع والتوصيل.')}</p>
        </div>
      </div>
      {!data.siteSlug ? (
        <Alert tone="warn" title={tr('المتجر يعمل على موقع الشركة')}>
          <Link href="/site">{tr('أنشئ الموقع أولًا')}</Link>
        </Alert>
      ) : !data.sitePublished ? (
        <Alert tone="warn" title={tr('الموقع غير منشور، فلا يرى الزوار المتجر.')}>
          <Link href="/site">{tr('انشر الموقع')}</Link>
        </Alert>
      ) : null}
      <form className="web-form" onSubmit={save} noValidate>
        <fieldset disabled={!manage} style={{ display: 'contents' }}>
          <section className="t-panel" aria-label={tr('عام')}>
            <div className="t-panel-b">
              <Check
                label={tr('المتجر مفتوح لاستقبال الطلبات')}
                checked={form.isOpen}
                onChange={(isOpen) => set({ isOpen })}
              />
              <SelectField
                label={tr('مستودع المتجر')}
                value={form.warehouseId}
                onChange={(e) => set({ warehouseId: e.target.value })}
              >
                {form.warehouseId ? null : <option value="">{tr('اختر مستودعًا')}</option>}
                {data.warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.nameAr}
                  </option>
                ))}
              </SelectField>
              <SelectField
                label={tr('قائمة أسعار المتجر')}
                value={form.priceListId}
                onChange={(e) => set({ priceListId: e.target.value })}
              >
                <option value="">{tr('أسعار البيع الأساسية')}</option>
                {data.priceLists.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </SelectField>
              <Field
                label={tr('أقل طلب شامل الضريبة بدون التوصيل ({currency})', { currency })}
                inputMode="decimal"
                dir="ltr"
                value={form.minOrder}
                error={minOk ? null : tr('مبلغ غير صحيح')}
                onChange={(e) => set({ minOrder: latin(e.target.value) })}
              />
              <TextArea
                label={tr('ملاحظة تظهر عند إتمام الطلب')}
                maxLength={500}
                rows={2}
                value={form.note}
                onChange={(e) => set({ note: e.target.value })}
              />
            </div>
          </section>
          <section className="t-panel" aria-labelledby="shop-pay">
            <div className="t-panel-h">
              <h2 id="shop-pay">{tr('الدفع')}</h2>
            </div>
            <div className="t-panel-b">
              <Check
                label={tr('الدفع عند الاستلام')}
                checked={form.cod}
                onChange={(cod) => set({ cod })}
              />
              <Check
                label={tr('تحويل بنكي')}
                checked={form.bankTransfer}
                onChange={(bankTransfer) => set({ bankTransfer })}
              />
              {form.bankTransfer ? (
                <TextArea
                  label={tr('بيانات الحساب البنكي')}
                  hint={tr('اسم البنك وصاحب الحساب ورقم الآيبان. تظهر لمن يختار التحويل.')}
                  required
                  maxLength={500}
                  rows={3}
                  value={form.bankDetails}
                  onChange={(e) => set({ bankDetails: e.target.value })}
                />
              ) : null}
              {!paymentOk ? (
                <p className="t-error">{tr('اختر طريقة دفع واحدة على الأقل.')}</p>
              ) : null}
              <Alert tone="info" title={tr('الدفع الإلكتروني بالبطاقة غير متاح بعد.')} />
            </div>
          </section>
        </fieldset>
        <Messages error={error} notice={notice} />
        {manage ? (
          <div>
            <button type="submit" className="t-btn t-btn-primary" disabled={busy || !valid}>
              {tr('حفظ')}
            </button>
          </div>
        ) : null}
      </form>
      <section className="t-panel" style={{ maxWidth: 860 }} aria-labelledby="shop-delivery">
        <div className="t-panel-h">
          <h2 id="shop-delivery">{tr('طرق التوصيل والاستلام')}</h2>
        </div>
        {!data.settings ? (
          <div className="t-panel-b t-muted">
            {tr('احفظ الإعدادات أولًا والمتجر مغلق، ثم أضف طرق التوصيل وافتح المتجر.')}
          </div>
        ) : null}
        {methods.length ? (
          <ul className="t-list">
            {methods.map((m) => (
              <li key={m.id} className="t-list-row web-row">
                <span className="web-main">
                  <b>{m.name}</b>{' '}
                  {m.name === (m.kind === 'pickup' ? tr('استلام من المحل') : tr('توصيل')) ? null : (
                    <span className="t-muted">
                      {m.kind === 'pickup' ? tr('استلام من المحل') : tr('توصيل')}
                    </span>
                  )}
                  <br />
                  {compare(m.fee, '0') > 0 ? (
                    <>
                      <span className="t-num">{money(m.fee)}</span>{' '}
                      {m.feeIncludesTax ? tr('شامل الضريبة') : tr('قبل الضريبة')}
                      {!m.feeIncludesTax && m.feeWithTax ? (
                        <>
                          {tr('،')} <span className="t-num">{money(m.feeWithTax)}</span>{' '}
                          {tr('شامل الضريبة')}
                        </>
                      ) : null}
                    </>
                  ) : (
                    tr('مجاني')
                  )}
                  {m.freeOver ? tr(' · مجاني من {freeOver}', { freeOver: money(m.freeOver) }) : ''}
                </span>
                <span className={`t-badge ${m.isActive ? 'is-ok' : ''}`}>
                  {m.isActive ? tr('مفعّلة') : tr('موقوفة')}
                </span>
                {manage ? (
                  <span className="t-row">
                    <button
                      type="button"
                      className="t-btn t-btn-ghost t-btn-sm"
                      aria-label={tr('تعديل {name}', { name: m.name })}
                      onClick={() => setEditing({ method: m })}
                    >
                      {tr('تعديل')}
                    </button>
                    <button
                      type="button"
                      className="t-btn t-btn-ghost t-btn-sm"
                      aria-label={tr('حذف {name}', { name: m.name })}
                      onClick={() => setRemoving(m)}
                    >
                      {tr('حذف')}
                    </button>
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <Empty title={tr('لا توجد طرق توصيل')} icon="info" />
        )}
        {manage ? (
          <div className="t-panel-f">
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => setEditing({ method: null })}
            >
              {tr('إضافة طريقة')}
            </button>
          </div>
        ) : null}
      </section>
      <Coupons manage={manage} />
      {editing ? (
        <MethodDialog
          method={editing.method}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      ) : null}
      {removing ? (
        <ConfirmDialog
          title={tr('حذف طريقة التوصيل')}
          confirm={tr('حذف')}
          danger
          busy={busy}
          onClose={() => setRemoving(null)}
          onConfirm={() =>
            void run(async () => {
              await api(`${SHOP}/delivery-methods/${removing.id}`, { method: 'DELETE' });
              reload();
            }).then(() => setRemoving(null))
          }
        >
          {tr('تُحذف «{name}». الطلبات السابقة تحتفظ باسمها.', { name: removing.name })}
        </ConfirmDialog>
      ) : null}
    </>
  );
}
