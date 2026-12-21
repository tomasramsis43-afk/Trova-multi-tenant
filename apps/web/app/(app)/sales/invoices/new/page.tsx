'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { DocEditor } from '../../../../../components/sales/doc-editor';
import { Loading } from '../../../../../components/ui';

function Editor() {
  const edit = useSearchParams().get('edit');
  return <DocEditor key={edit ?? 'new'} kind="invoice" editId={edit} />;
}

export default function NewInvoicePage() {
  return (
    <Suspense fallback={<Loading />}>
      <Editor />
    </Suspense>
  );
}
