import Link from 'next/link';
import type { ImportKind } from '../../lib/import/fields';
import { tr } from '../../lib/i18n';

/** Goes to the import screen with the kind of file already chosen. */
export function ImportLink({ kind }: { kind: ImportKind }) {
  return (
    <Link className="t-btn t-btn-secondary" href={`/imports?type=${kind}`}>
      {tr('استيراد من Excel')}
    </Link>
  );
}
