'use client';

import Link from 'next/link';
import { AuthCard } from '../components/auth-card';
import { tr } from '../lib/i18n';

/** Any address outside the companies' sites that leads nowhere. */
export default function NotFound() {
  return (
    <main className="t-auth">
      <AuthCard title={tr('الصفحة غير موجودة')} subtitle={tr('ربما تغيّر عنوانها أو لم تعد متاحة.')}>
        <Link className="t-btn t-btn-primary t-btn-lg" href="/">
          {tr('العودة إلى الرئيسية')}
        </Link>
      </AuthCard>
    </main>
  );
}
