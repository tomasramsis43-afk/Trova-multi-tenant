'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { ImportScreen } from '../../../components/import/import-screen';
import { Loading } from '../../../components/ui';

function Page() {
  const type = useSearchParams().get('type');
  // A link to another kind of file starts the screen over.
  return <ImportScreen key={type ?? ''} initial={type} />;
}

export default function ImportsPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Page />
    </Suspense>
  );
}
