'use client';

import { SessionProvider } from '../../lib/session';
import { Alert, Loading } from '../ui';
import { KitchenScreen } from './kitchen-screen';

/** Full screen, without the dock: signed in like the rest of the program. */
export function KitchenApp() {
  return (
    <SessionProvider
      fallback={<Loading label="جارٍ فتح شاشة المطبخ" />}
      failed={(retry) => (
        <main className="t-auth">
          <section className="t-auth-card">
            <Alert tone="bad" title="تعذّر الاتصال بالخادم." />
            <button type="button" className="t-btn t-btn-primary t-btn-lg" onClick={retry}>
              إعادة المحاولة
            </button>
          </section>
        </main>
      )}
    >
      <KitchenScreen />
    </SessionProvider>
  );
}
