'use client';

import {
  DevicesPanel,
  FlaggedPanel,
  RefusedPanel,
  ReturnsPanel,
  SalesPanel,
} from '../../../components/pos/admin';
import { PaymentsPanel, ShiftsPanel } from '../../../components/pos/admin-settings';
import { OpenShiftsPanel } from '../../../components/pos/cash-moves';
import { useLoad } from '../../../components/purchases/common';
import { api } from '../../../lib/api';
import { POS_ERRORS } from '../../../lib/messages/pos';
import { can, canCompany } from '../../../lib/nav';
import { useSession } from '../../../lib/session';
import type { PosDeviceView } from '../../../lib/types';
import { tr } from '../../../lib/i18n';

export default function PosAdminPage() {
  const { access } = useSession();
  const manage = can(access, 'pos.devices.manage');
  const review = can(access, 'pos.sales.view');
  const { data, error, reload } = useLoad(
    () => api<PosDeviceView[]>('/v1/pos/devices'),
    '',
    POS_ERRORS,
  );
  const codes = new Map((data ?? []).map((d) => [d.id, d.code]));

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('إدارة نقاط البيع')}</h1>
          <p className="t-muted">
            {tr('الأجهزة والورديات وطرق الدفع، والمبيعات التي لم تدخل الحسابات')}
          </p>
        </div>
      </div>
      {review ? <SalesPanel codes={codes} manage={manage} /> : null}
      {review ? <FlaggedPanel codes={codes} manage={manage} /> : null}
      {review ? <RefusedPanel codes={codes} /> : null}
      {review ? <ReturnsPanel codes={codes} /> : null}
      {manage ? <OpenShiftsPanel /> : null}
      {review ? <ShiftsPanel codes={codes} manage={manage} /> : null}
      {/* Ways to pay belong to the company. */}
      {canCompany(access, 'pos.devices.manage') ? <PaymentsPanel /> : null}
      <DevicesPanel devices={data} error={error} reload={reload} manage={manage} />
    </>
  );
}
