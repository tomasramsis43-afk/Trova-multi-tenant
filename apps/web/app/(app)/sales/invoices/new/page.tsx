'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { DocEditor } from '../../../../../components/sales/doc-editor';
import { Loading } from '../../../../../components/ui';
import { urlId } from '../../../../../lib/commands';

function Editor() {
  const params = useSearchParams();
  const edit = params.get('edit');
  const project = edit ? null : params.get('project');
  const debit = edit ? null : params.get('debit');
  const customer = edit || debit ? '' : urlId(params.get('customer'));
  return (
    <DocEditor
      key={`${edit ?? debit ?? project ?? 'new'}|${customer}`}
      kind="invoice"
      editId={edit}
      newProjectId={project}
      correctsId={debit}
      newCustomerId={customer}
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
