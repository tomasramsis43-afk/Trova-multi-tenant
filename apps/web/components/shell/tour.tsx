'use client';

import { useEffect, useState } from 'react';
import { tr } from '../../lib/i18n';

const EVENT = 'trova:start-tour';
const seenKey = (userId: string) => `trova-tour-seen:${userId}`;

/** Each step points at the element marked data-tour="<target>". */
const STEPS = [
  {
    target: 'dock',
    title: 'الأقسام',
    text: 'أقسامك المثبتة أعلى الشاشة، ومن «كل الأقسام» تصل إلى الباقي وتثبّت ما تريد.',
  },
  {
    target: 'search',
    title: 'البحث',
    text: 'اكتب في الشريط أسفل الصفحة اسم الشاشة أو ما تريد، مثل «كم بعنا اليوم»، أو اضغط Ctrl K.',
  },
  {
    target: 'company',
    title: 'الشركة الحالية',
    text: 'كل ما تراه يخص هذه الشركة. بدّل بينها من هنا.',
  },
  { target: 'notifications', title: 'الإشعارات', text: 'طلبات الموافقة وردود الدعم تصلك هنا.' },
  {
    target: 'help',
    title: 'المساعدة',
    text: 'شرح الشاشة التي أنت فيها، وتذاكر الدعم لو احتجت مساعدة.',
  },
] as const;

export function startTour(): void {
  window.dispatchEvent(new Event(EVENT));
}

function remember(userId: string): void {
  try {
    window.localStorage.setItem(seenKey(userId), '1');
  } catch {
    // Private mode: the tour just shows again next time.
  }
}

function seen(userId: string): boolean {
  try {
    return window.localStorage.getItem(seenKey(userId)) !== null;
  } catch {
    return true;
  }
}

/** A short walk round the shell: once on a user's first visit to the home page. */
export function Tour({ userId, auto }: { userId: string; auto: boolean }) {
  const [step, setStep] = useState<number | null>(null);

  useEffect(() => {
    if (auto && !seen(userId)) setStep(0);
  }, [auto, userId]);

  useEffect(() => {
    const start = () => setStep(0);
    window.addEventListener(EVENT, start);
    return () => window.removeEventListener(EVENT, start);
  }, []);

  const current = step === null ? null : STEPS[step];

  useEffect(() => {
    if (!current) return;
    const el = document.querySelector(`[data-tour="${current.target}"]`);
    el?.classList.add('t-tour-on');
    return () => el?.classList.remove('t-tour-on');
  }, [current]);

  if (step === null || !current) return null;
  const end = () => {
    remember(userId);
    setStep(null);
  };
  const last = step === STEPS.length - 1;
  return (
    <section
      className="t-tour"
      role="dialog"
      aria-labelledby="tour-title"
      onKeyDown={(e) => e.key === 'Escape' && end()}
    >
      <p className="t-muted" style={{ margin: 0, fontSize: 12 }}>
        {tr('{n} من {total}', { n: step + 1, total: STEPS.length })}
      </p>
      <h2 id="tour-title">{tr(current.title)}</h2>
      <p>{tr(current.text)}</p>
      <div className="t-row">
        <button
          type="button"
          className="t-btn t-btn-primary t-btn-sm"
          onClick={() => (last ? end() : setStep(step + 1))}
          autoFocus
        >
          {last ? tr('تم') : tr('التالي')}
        </button>
        {step > 0 ? (
          <button
            type="button"
            className="t-btn t-btn-ghost t-btn-sm"
            onClick={() => setStep(step - 1)}
          >
            {tr('السابق')}
          </button>
        ) : null}
        {last ? null : (
          <button type="button" className="t-btn t-btn-ghost t-btn-sm t-push" onClick={end}>
            {tr('تخطي')}
          </button>
        )}
      </div>
    </section>
  );
}
