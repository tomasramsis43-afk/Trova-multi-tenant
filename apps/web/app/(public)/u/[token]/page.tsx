'use client';

import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { AuthCard } from '../../../../components/auth-card';
import { Alert, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';

interface View {
  company: string;
  address: string;
  channel: 'email' | 'whatsapp';
  done: boolean;
}

/** Where the link at the end of a marketing message leads. No account needed. */
export default function UnsubscribePage() {
  const { token } = useParams<{ token: string }>();
  const path = `/v1/public/unsubscribe/${encodeURIComponent(token)}`;
  const [view, setView] = useState<View | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<View>(path).then(setView, () => setFailed(true));
  }, [path]);

  async function stop() {
    setBusy(true);
    try {
      setView(await api<View>(path, { method: 'POST' }));
    } catch {
      setFailed(true);
    }
    setBusy(false);
  }

  return (
    <AuthCard title={view?.done ? 'تم إيقاف الرسائل' : 'إيقاف الرسائل'}>
      {failed ? (
        <Alert tone="bad" title="تعذر فتح الرابط. تأكد أنك نسخته كاملًا، أو حاول بعد قليل." />
      ) : !view ? (
        <Loading />
      ) : view.done ? (
        <p>
          لن تصلك رسائل {view.company} على <span dir="ltr">{view.address}</span> بعد الآن.
        </p>
      ) : (
        <>
          <p>
            هل تريد إيقاف رسائل {view.company} إلى <span dir="ltr">{view.address}</span>؟
          </p>
          <button
            type="button"
            className="t-btn t-btn-primary t-btn-lg"
            disabled={busy}
            onClick={() => void stop()}
          >
            أوقف الرسائل
          </button>
        </>
      )}
    </AuthCard>
  );
}
