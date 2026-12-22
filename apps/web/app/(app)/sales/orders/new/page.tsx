'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { DocEditor } from '../../../../../components/sales/doc-editor';
import { Loading } from '../../../../../components/ui';

function Editor() {
  const params = useSearchParams();
  const edit = params.get('edit');
  const kind = params.get('kind') === 'order' ? 'order' : 'quote';
  const lead = kind === 'quote' && !edit ? params.get('lead') : null;
  return <DocEditor key={`${kind}${edit ?? lead ?? ''}`} kind={kind} editId={edit} leadId={lead} />;
}

export default function NewOrderPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Editor />
    </Suspense>
  );
}
