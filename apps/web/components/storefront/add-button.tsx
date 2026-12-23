'use client';

import { useEffect, useState } from 'react';
import { addToCart, MAX_QTY } from '../../lib/storefront/cart';

/** Adds to the cart and says so on the button itself. */
export function AddButton({
  slug,
  productId,
  name,
  qty = 1,
  max = MAX_QTY,
  big = false,
}: {
  slug: string;
  productId: string;
  name: string;
  qty?: number;
  max?: number;
  big?: boolean;
}) {
  const [state, setState] = useState<'idle' | 'added' | 'full'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const t = setTimeout(() => setState('idle'), 2000);
    return () => clearTimeout(t);
  }, [state]);
  return (
    <button
      type="button"
      className={big ? 'st-btn st-btn-fill st-btn-big' : 'st-btn st-btn-line'}
      aria-label={state === 'idle' ? `أضف ${name} إلى السلة` : undefined}
      onClick={() => setState(addToCart(slug, productId, qty, max) ? 'added' : 'full')}
    >
      <span role="status">
        {state === 'added' ? 'أضيف للسلة' : state === 'full' ? 'السلة ممتلئة' : 'أضف للسلة'}
      </span>
    </button>
  );
}
