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
  const project = edit ? null : params.get('project');
  return (
    <DocEditor
      key={`${kind}${edit ?? lead ?? project ?? ''}`}
      kind={kind}
      editId={edit}
      leadId={lead}
      newProjectId={project}
    />
  );
}

export default function NewOrderPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Editor />
    </Suspense>
  );
}
