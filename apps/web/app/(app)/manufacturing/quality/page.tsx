'use client';

import { useState } from 'react';
import { useMfgAccess } from '../../../../components/manufacturing/data';
import { InspectionLog, Plans, Waiting } from '../../../../components/manufacturing/quality';
import { Segments } from '../../../../components/sales/common';
import { tr } from '../../../../lib/i18n';

type Tab = 'waiting' | 'log' | 'plans';

export default function QualityPage() {
  const { may } = useMfgAccess();
  const [tab, setTab] = useState<Tab>('waiting');
  return (
    <>
      <div className="t-ph">
        <h1>{tr('فحص الجودة')}</h1>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <Segments<Tab>
          label={tr('القسم')}
          value={tab}
          onChange={setTab}
          options={[
            ['waiting', tr('بانتظار الفحص')],
            ['log', tr('سجل الفحوص')],
            ['plans', tr('نماذج الفحص')],
          ]}
        />
      </div>
      {tab === 'waiting' ? <Waiting manage={may('quality.manage')} /> : null}
      {tab === 'log' ? <InspectionLog /> : null}
      {tab === 'plans' ? <Plans manage={may('quality.manage')} /> : null}
    </>
  );
}
