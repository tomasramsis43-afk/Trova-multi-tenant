'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { DocEditor } from '../../../../../components/sales/doc-editor';
import { Loading } from '../../../../../components/ui';

function Editor() {
  const params = useSearchParams();
  const edit = params.get('edit');
  const project = edit ? null : params.get('project');
  const debit = edit ? null : params.get('debit');
  return (
    <DocEditor
      key={edit ?? debit ?? project ?? 'new'}
      kind="invoice"
      editId={edit}
      newProjectId={project}
      correctsId={debit}
    />
  );
}

export default function NewInvoicePage() {
  return (
    <Suspense fallback={<Loading />}>
      <Editor />
    </Suspense>
  );
}
