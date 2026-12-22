'use client';

import { Denied, EventsTable, LoadMore, usePanelList } from '../../../components/platform/common';
import { Alert, Empty, Loading } from '../../../components/ui';
import type { EventRow } from '../../../lib/platform';

export default function PlatformLogPage() {
  const list = usePanelList<EventRow>('/v1/platform/events');
  if (list.denied) return <Denied />;
  return (
    <main className="t-page">
      <div className="t-ph">
        <div>
          <h1>سجل العمليات</h1>
          <p>كل تغيير تم على اشتراك أي شركة من هذه اللوحة. السجل لا يُعدّل ولا يُحذف.</p>
        </div>
      </div>
      {list.error ? <Alert tone="bad" title={list.error} /> : null}
      <section className="t-panel">
        {!list.rows ? (
          list.error ? null : (
            <Loading />
          )
        ) : list.rows.length === 0 ? (
          <Empty title="لا توجد عمليات بعد" icon="info" />
        ) : (
          <EventsTable rows={list.rows} />
        )}
        <LoadMore list={list} />
      </section>
    </main>
  );
}
