'use client';

import { SessionProvider } from '../../lib/session';
import { Alert, Loading } from '../ui';
import { KitchenScreen } from './kitchen-screen';
import { tr } from '../../lib/i18n';

/** Full screen, without the dock: signed in like the rest of the program. */
export function KitchenApp() {
  return (
    <SessionProvider
      fallback={<Loading label={tr('جارٍ فتح شاشة المطبخ')} />}
      failed={(retry) => (
        <main className="t-auth">
          <section className="t-auth-card">
            <Alert tone="bad" title={tr('تعذّر الاتصال بالخادم.')} />
            <button type="button" className="t-btn t-btn-primary t-btn-lg" onClick={retry}>
              {tr('إعادة المحاولة')}
            </button>
          </section>
        </main>
      )}
    >
      <KitchenScreen />
    </SessionProvider>
  );
}
