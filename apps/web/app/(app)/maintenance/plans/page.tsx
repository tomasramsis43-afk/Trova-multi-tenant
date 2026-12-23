'use client';

import Link from 'next/link';
import { useState } from 'react';
import { MNT, useMntAccess, type Plan } from '../../../../components/maintenance/data';
import { PlanDialog } from '../../../../components/maintenance/plan-dialog';
import { PlanList } from '../../../../components/maintenance/plan-list';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { Alert, Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { MAINTENANCE_ERRORS } from '../../../../lib/messages/maintenance';
import { tr } from '../../../../lib/i18n';

export default function MaintenancePlansPage() {
  const { may } = useMntAccess();
  const manage = may('equipment.manage');
  const plans = useLoad(() => api<Plan[]>(`${MNT}/plans?limit=200`), '', MAINTENANCE_ERRORS);
  const [adding, setAdding] = useState(false);

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('الصيانة الدورية')}</h1>
          <p className="t-muted">{tr('خطط المعدات مرتبة حسب الموعد القادم.')}</p>
        </div>
        {manage ? (
          <div className="t-row t-push">
            <button type="button" className="t-btn t-btn-primary" onClick={() => setAdding(true)}>
              {tr('خطة جديدة')}
            </button>
          </div>
        ) : null}
      </div>
      {plans.error && plans.data ? <Alert tone="bad" title={plans.error} /> : null}
      {!plans.data ? (
        <Pending error={plans.error} retry={plans.reload} />
      ) : (
        <section className="t-panel">
          {plans.data.length ? (
            <PlanList plans={plans.data} onChanged={plans.reload} />
          ) : (
            <Empty title={tr('لا توجد خطط صيانة دورية بعد')} icon="info">
              {manage ? tr('أضف خطة ليُنشأ أمر الصيانة تلقائيًا في موعده. ') : null}
              <Link href="/maintenance/equipment">{tr('المعدات')}</Link>
            </Empty>
          )}
        </section>
      )}
      {adding ? (
        <PlanDialog
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            plans.reload();
          }}
        />
      ) : null}
    </>
  );
}
