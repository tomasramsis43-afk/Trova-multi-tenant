'use client';

import { BranchPicker } from '../../../../components/restaurant/branch-picker';
import {
  R,
  useBranch,
  useLive,
  type Area,
  type Named,
} from '../../../../components/restaurant/data';
import { DeliverySetup } from '../../../../components/restaurant/delivery-setup';
import { NameList } from '../../../../components/restaurant/name-list';
import { ServiceCharge } from '../../../../components/restaurant/service-charge';
import { TablesPanel } from '../../../../components/restaurant/tables-panel';
import { Alert, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { tr } from '../../../../lib/i18n';
import { canCompany } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

export default function RestaurantSetupPage() {
  const { access } = useSession();
  const { branches, branchId, choose, error: branchError } = useBranch();
  const floor = useLive(() => api<{ areas: Area[] }>(`${R}/floor?branchId=${branchId}`), branchId);
  const stations = useLive(() => api<Named[]>(`${R}/stations`), 'stations');
  const error = branchError ?? floor.error ?? stations.error;

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('الطاولات والمحطات')}</h1>
          <p>{tr('مناطق الفرع وطاولاته، ومحطات المطبخ التي تصلها الأصناف.')}</p>
        </div>
        <div className="t-row t-push">
          <BranchPicker branches={branches} value={branchId} onChange={choose} />
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {!floor.data || !stations.data ? (
        error ? null : (
          <Loading />
        )
      ) : (
        <>
          <div className="rs-cols">
            <NameList
              title={tr('المناطق')}
              noun={tr('منطقة', undefined, 'noun')}
              path="areas"
              extra={{ branchId: branchId! }}
              items={floor.data.areas}
              onChanged={floor.reload}
            />
            {/* Stations are the company's; a branch role reads them on its tables. */}
            {canCompany(access, 'restaurant.settings.manage') ? (
              <NameList
                title={tr('محطات المطبخ')}
                noun={tr('محطة', undefined, 'noun')}
                path="stations"
                items={stations.data}
                onChanged={stations.reload}
              />
            ) : null}
          </div>
          <TablesPanel areas={floor.data.areas} onChanged={floor.reload} />
          <DeliverySetup branchId={branchId!} />
          {canCompany(access, 'restaurant.settings.manage') ? <ServiceCharge /> : null}
        </>
      )}
    </>
  );
}
