'use client';

import { useState } from 'react';
import { tr } from '../../lib/i18n';

export const shopAddress = (slug: string) => `${window.location.origin}/s/${slug}`;

/** The address buyers open: to copy, send on WhatsApp, or look at. */
export function ShopLink({ slug }: { slug: string }) {
  const [copied, setCopied] = useState(false);
  const url = shopAddress(slug);
  return (
    <div className="t-stack">
      <span className="web-url" dir="ltr">
        {url}
      </span>
      <div className="t-row">
        <button
          type="button"
          className="t-btn t-btn-secondary"
          onClick={() =>
            void navigator.clipboard?.writeText(url).then(
              () => setCopied(true),
              () => undefined,
            )
          }
        >
          {copied ? tr('نُسخ الرابط') : tr('انسخ رابط المتجر')}
        </button>
        <a
          className="t-btn t-btn-secondary"
          href={`https://wa.me/?text=${encodeURIComponent(url)}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          {tr('أرسله على واتساب')}
        </a>
        <a className="t-btn t-btn-ghost" href={url} target="_blank" rel="noopener noreferrer">
          {tr('افتح المتجر')}
        </a>
      </div>
    </div>
  );
}
