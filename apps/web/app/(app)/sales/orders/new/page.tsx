'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { DocEditor } from '../../../../../components/sales/doc-editor';
import { Loading } from '../../../../../components/ui';

function Editor() {
  const params = useSearchParams();
  const edit = params.get('edit');
  const kind = params.get('kind') === 'order' ? 'order' : 'quote';
  return <DocEditor key={`${kind}${edit ?? ''}`} kind={kind} editId={edit} />;
}

export default function NewOrderPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Editor />
    </Suspense>
  );
}
