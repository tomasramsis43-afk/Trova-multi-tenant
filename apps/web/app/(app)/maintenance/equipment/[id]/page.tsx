'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  Fact,
  FailureAlert,
  MNT,
  OrderList,
  useMntAccess,
  useMntSave,
  type Equipment,
  type OrderRow,
} from '../../../../../components/maintenance/data';
import { EquipmentDialog } from '../../../../../components/maintenance/equipment-dialog';
import { PlanDialog } from '../../../../../components/maintenance/plan-dialog';
import { MeterPanel } from '../../../../../components/maintenance/meter';
import { PlanList } from '../../../../../components/maintenance/plan-list';
import { ReportDialog } from '../../../../../components/maintenance/report-dialog';
import { ConfirmDialog, money, Pending, useLoad } from '../../../../../components/purchases/common';
import { Alert } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatDate } from '../../../../../lib/format';
import { MAINTENANCE_ERRORS } from '../../../../../lib/messages/maintenance';
import { tr } from '../../../../../lib/i18n';

type Asking = 'report' | 'edit' | 'plan' | 'retire' | 'delete' | null;

export default function OneEquipmentPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { access, may, mayReport } = useMntAccess();
  const manage = may('equipment.manage');
  const history = may('orders.view');
  const equipment = useLoad(() => api<Equipment>(`${MNT}/equipment/${id}`), id, MAINTENANCE_ERRORS);
  const orders = useLoad(
    async () =>
      history ? await api<OrderRow[]>(`${MNT}/orders?equipmentId=${id}&limit=200`) : null,
    `${id}|${history}`,
    MAINTENANCE_ERRORS,
  );
  const [asking, setAsking] = useState<Asking>(null);
  const { busy, failure, save } = useMntSave();

  if (!equipment.data) return <Pending error={equipment.error} retry={equipment.reload} />;
  const e = equipment.data;
  const t = e.totals;
  const currency = access.company.baseCurrency;
  const close = () => setAsking(null);
  const reload = () => {
    close();
    equipment.reload();
    orders.reload();
  };
  const setActive = (isActive: boolean) =>
    void save(async () => {
      await api(`${MNT}/equipment/${e.id}`, { method: 'PATCH', body: { isActive } });
      reload();
    });
  const costs = (
    [
      [tr('قطع الغيار'), t.partsCost],
      [tr('أجور العمالة'), t.labourCost],
      [tr('تكلفة خارجية'), t.externalCost],
      [tr('إجمالي التكلفة'), t.totalCost],
    ] as [string, string | null][]
  ).filter((c): c is [string, string] => c[1] !== null);
  const facts: [string, string | null][] = [
    [tr('الفئة'), e.category],
    [tr('الفرع'), e.branch.name],
    [tr('المكان', undefined, 'place'), e.location],
    [tr('المسؤول'), e.responsible?.email ?? null],
    [tr('الشركة المصنعة'), e.manufacturer],
    [tr('الطراز'), e.model],
    [tr('الرقم التسلسلي'), e.serialNo],
    [tr('تاريخ الشراء'), formatDate(e.purchasedOn) || null],
    [tr('الضمان حتى'), formatDate(e.warrantyUntil) || null],
    [tr('العميل'), e.customer?.nameAr ?? null],
    [tr('الأصل الثابت'), e.asset ? `${e.asset.code} ${e.asset.name}` : null],
    [tr('ملاحظات'), e.notes],
  ];

  return (
    <>
      <div className="t-ph">
        <div>
          <p>
            <Link href="/maintenance/equipment">{tr('المعدات')}</Link>
          </p>
          <h1>{e.name}</h1>
          <p className="t-num t-muted">{e.code}</p>
        </div>
        <div className="t-row t-push mnt-side">
          {e.isDown ? <span className="t-badge is-bad">{tr('المعدة متوقفة')}</span> : null}
          {e.isActive ? null : <span className="t-badge">{tr('خارج الخدمة')}</span>}
        </div>
      </div>
      <div className="t-row mnt-hits">
        {mayReport && e.isActive ? (
          <button type="button" className="t-btn t-btn-primary" onClick={() => setAsking('report')}>
            {tr('الإبلاغ عن عطل')}
          </button>
        ) : null}
        {manage ? (
          <>
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => setAsking('edit')}
            >
              {tr('تعديل')}
            </button>
            {e.isActive ? (
              <button
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() => setAsking('retire')}
              >
                {tr('إخراج من الخدمة')}
              </button>
            ) : (
              <button
                type="button"
                className="t-btn t-btn-secondary"
                disabled={busy}
                onClick={() => setActive(true)}
              >
                {tr('إعادة للخدمة')}
              </button>
            )}
            <button
              type="button"
              className="t-btn t-btn-danger-quiet"
              onClick={() => setAsking('delete')}
            >
              {tr('حذف')}
            </button>
          </>
        ) : null}
      </div>
      {equipment.error ? <Alert tone="bad" title={equipment.error} /> : null}
      <FailureAlert failure={failure} />

      <section className="t-panel">
        <dl className="t-facts t-panel-b">
          {facts.map(([label, value]) =>
            value ? (
              <Fact key={label} label={label}>
                {value}
              </Fact>
            ) : null,
          )}
        </dl>
      </section>

      <section className="t-panel" aria-label={tr('الملخص')}>
        <div className="t-panel-h">
          <h2>{tr('الملخص')}</h2>
        </div>
        <dl className="t-facts t-panel-b">
          <Fact label={tr('أوامر منتهية')}>
            <span className="t-num">{t.orders}</span>
          </Fact>
          <Fact label={tr('الأعطال')}>
            <span className="t-num">{t.breakdowns}</span>
          </Fact>
          <Fact label={tr('ساعات التوقف')}>
            <span className="t-num">{t.downtimeHours}</span>
          </Fact>
          {costs.map(([label, value]) => (
            <Fact key={label} label={label}>
              <span className="t-num">{money(value, currency)}</span>
            </Fact>
          ))}
        </dl>
      </section>

      <MeterPanel equipment={e} onChanged={reload} />
      <section className="t-panel" aria-label={tr('خطط الصيانة')}>
        <div className="t-panel-h">
          <h2>{tr('خطط الصيانة')}</h2>
          {manage && e.isActive ? (
            <button
              type="button"
              className="t-btn t-btn-secondary t-btn-sm t-push"
              onClick={() => setAsking('plan')}
            >
              {tr('خطة جديدة')}
            </button>
          ) : null}
        </div>
        {e.plans.length ? (
          <PlanList plans={e.plans} withEquipment={false} onChanged={reload} />
        ) : (
          <p className="t-panel-b t-muted">{tr('لا توجد خطط صيانة دورية لهذه المعدة.')}</p>
        )}
      </section>

      {history ? (
        <section className="t-panel" aria-label={tr('سجل الأوامر')}>
          <div className="t-panel-h">
            <h2>{tr('سجل الأوامر')}</h2>
          </div>
          {!orders.data ? (
            <div className="t-panel-b">
              <Pending error={orders.error} retry={orders.reload} />
            </div>
          ) : orders.data.length ? (
            <OrderList rows={orders.data} withEquipment={false} />
          ) : (
            <p className="t-panel-b t-muted">{tr('لا توجد أوامر صيانة لهذه المعدة.')}</p>
          )}
        </section>
      ) : null}

      {asking === 'report' ? (
        <ReportDialog
          equipmentId={e.id}
          onClose={close}
          onSaved={(order) => router.push(`/maintenance/orders/${order}`)}
        />
      ) : null}
      {asking === 'edit' ? (
        <EquipmentDialog equipment={e} onClose={close} onSaved={reload} />
      ) : null}
      {asking === 'plan' ? (
        <PlanDialog equipmentId={e.id} onClose={close} onSaved={reload} />
      ) : null}
      {asking === 'retire' ? (
        <ConfirmDialog
          title={tr('إخراج المعدة من الخدمة')}
          confirm={tr('إخراج من الخدمة')}
          busy={busy}
          onClose={close}
          onConfirm={() => {
            close();
            setActive(false);
          }}
        >
          {tr('لا تُسجل أعطال على المعدة ولا تُنشأ لها أوامر دورية حتى تعود للخدمة.')}
        </ConfirmDialog>
      ) : null}
      {asking === 'delete' ? (
        <ConfirmDialog
          title={tr('حذف المعدة')}
          confirm={tr('حذف')}
          danger
          busy={busy}
          onClose={close}
          onConfirm={() => {
            close();
            void save(async () => {
              await api(`${MNT}/equipment/${e.id}`, { method: 'DELETE' });
              router.push('/maintenance/equipment');
            });
          }}
        >
          {tr('تُحذف المعدة وخطط صيانتها. المعدة التي لها أوامر صيانة لا تُحذف.')}
        </ConfirmDialog>
      ) : null}
    </>
  );
}
