'use client';

import { Suspense } from 'react';
import { InvoiceList } from '../../../../components/sales/invoice-list';
import { Loading } from '../../../../components/ui';

export default function InvoicesPage() {
  return (
    <Suspense fallback={<Loading />}>
      <InvoiceList />
    </Suspense>
  );
}
