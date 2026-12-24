'use client';

import Link from 'next/link';
import { formatDate } from '../../lib/format';
import { useSession } from '../../lib/session';
import { tr } from '../../lib/i18n';

/** An owner still in the days before two-step sign-in is compulsory: by when to turn it on. */
export function TwoStepLine() {
  const { me, access } = useSession();
  if (!access.mfaDueAt || me.user.mfaEnabled) return null;
  return (
    <p className="t-slim">
      <Link href="/account/security">
        {tr('احمِ حسابك قبل {date}', { date: formatDate(access.mfaDueAt.slice(0, 10)) })}
      </Link>
    </p>
  );
}
