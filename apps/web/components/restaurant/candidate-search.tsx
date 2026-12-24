'use client';

import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { useMoney } from '../sales/common';
import { R, useLive, type Candidate } from './data';
import { tr } from '../../lib/i18n';

/** Sellable items that can join the menu, or be charged as an option. */
export function CandidateSearch({
  forOption,
  onPick,
}: {
  forOption?: boolean;
  onPick: (item: Candidate) => void;
}) {
  const { money } = useMoney();
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 300);
    return () => clearTimeout(t);
  }, [text]);
  const query = new URLSearchParams({ q, ...(forOption ? { forOption: 'true' } : {}) }).toString();
  const { data, error } = useLive(() => api<Candidate[]>(`${R}/items/candidates?${query}`), query);
  return (
    <div className="rs-candidates">
      <input
        type="search"
        className="t-input"
        aria-label={tr('بحث عن صنف')}
        placeholder={tr('اسم الصنف أو رمزه')}
        maxLength={100}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {error ? <p className="t-error">{error}</p> : null}
      <div className="rs-candidate-list">
        {(data ?? []).map((c) => (
          <button type="button" key={c.id} className="rs-candidate" onClick={() => onPick(c)}>
            <span>{c.name}</span>
            <span className="t-num t-muted">{money(c.priceWithTax ?? c.unitPrice)}</span>
          </button>
        ))}
        {data && !data.length ? (
          <p className="t-muted">
            {tr('لا توجد أصناف مطابقة. يلزم للصنف سعر بيع ورمز ضريبة وألا يكون متتبعًا.')}
          </p>
        ) : null}
      </div>
    </div>
  );
}
