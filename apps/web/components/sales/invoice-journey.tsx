import Link from 'next/link';
import type { JourneyStep } from '../../lib/invoices';
import { tr } from '../../lib/i18n';

const STATE = { done: 'تمت', current: 'الحالية', todo: 'لم تتم' } as const;

/** «رحلة الصفقة»: a list beside the paper, a strip of dots on a phone. */
export function InvoiceJourney({ steps }: { steps: JourneyStep[] }) {
  return (
    <nav className="t-journey" aria-label={tr('رحلة الصفقة')}>
      <h2>{tr('رحلة الصفقة')}</h2>
      <ol>
        {steps.map((s) => {
          const label = (
            <>
              <span className="t-journey-long">{s.label}</span>
              <span className="t-journey-short">{s.short}</span>
            </>
          );
          return (
            <li
              key={s.key}
              className={`is-${s.state}`}
              aria-current={s.state === 'current' ? 'step' : undefined}
            >
              <span className="t-journey-dot" aria-hidden="true" />
              <div>
                <b>{s.href ? <Link href={s.href}>{label}</Link> : label}</b>
                <span className="t-sr">
                  {tr('، ')}
                  {tr(STATE[s.state])}
                </span>
                <span className="t-journey-note">{s.note}</span>
                {s.receipts?.map((r) => (
                  <span key={r.id} className="t-journey-note">
                    {r.href ? (
                      <Link href={r.href}>
                        <bdi dir="ltr">{r.number}</bdi>
                      </Link>
                    ) : (
                      <bdi dir="ltr">{r.number}</bdi>
                    )}
                    {tr('، ')}
                    {r.text}
                  </span>
                ))}
              </div>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
