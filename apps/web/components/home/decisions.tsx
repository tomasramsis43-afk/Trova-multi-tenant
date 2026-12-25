'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { money } from '../../lib/cash-timeline';
import { currencyLabel } from '../../lib/format';
import { DOC_TYPE } from '../../lib/labels';
import { noticeHref } from '../../lib/nav';
import { useSession } from '../../lib/session';
import type { ApprovalRequest, NotificationItem } from '../../lib/types';
import { Alert, Empty, Loading } from '../ui';
import { tr, isEn } from '../../lib/i18n';

export interface Decision {
  key: string;
  title: string;
  note: string | null;
  href: string;
  action: string;
}

function rows(
  approvals: ApprovalRequest[],
  notices: NotificationItem[],
  currency: string,
  skip?: (d: Decision) => boolean,
): Decision[] {
  const pending = approvals.map<Decision>((r) => ({
    key: r.id,
    title: `${tr(DOC_TYPE[r.docType] ?? 'طلب')}${
      r.facts.amount
        ? ` ${money(r.facts.amount)} ${currencyLabel(r.facts.currency ?? currency)}`
        : ''
    }`,
    note: tr('ينتظر موافقتك'),
    href: '/approvals',
    action: tr('راجع'),
  }));
  const news = notices
    // The request itself is already listed above.
    .filter((n) => !approvals.some((r) => n.link === `/approvals/${r.id}`))
    .map<Decision>((n) => ({
      key: n.id,
      title: (isEn() && n.titleEn) || n.titleAr,
      note: (isEn() && n.bodyEn) || n.bodyAr,
      href: n.link ? noticeHref(n.link) : '/notifications',
      action: tr('افتح'),
    }));
  return [...pending, ...news.filter((d) => !skip?.(d))].slice(0, 5);
}

/** Approvals this user can decide, then unread notifications; `failed` when neither answered. */
export async function loadDecisions(currency: string, skip?: (d: Decision) => boolean) {
  const [approvals, notices] = await Promise.allSettled([
    api<ApprovalRequest[]>('/v1/approvals/inbox'),
    api<{ items: NotificationItem[] }>(
      // More than are shown when some are left out, so the rest still have a place.
      `/v1/notifications?unread=true&limit=${skip ? 30 : 5}`,
    ),
  ]);
  return {
    failed: approvals.status === 'rejected' && notices.status === 'rejected',
    items: rows(
      approvals.status === 'fulfilled' && Array.isArray(approvals.value) ? approvals.value : [],
      notices.status === 'fulfilled' ? (notices.value.items ?? []) : [],
      currency,
      skip,
    ),
  };
}

/** «ينتظر قرارك»: approvals this user can decide, then unread notifications. */
export function Decisions() {
  const { access } = useSession();
  const [items, setItems] = useState<Decision[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    const found = await loadDecisions(access.company.baseCurrency);
    setFailed(found.failed);
    setItems(found.items);
  }, [access.company.baseCurrency]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="t-decide" aria-labelledby="h-decide">
      <div className="t-decide-h">
        <h2 id="h-decide">{tr('ينتظر قرارك')}</h2>
        <Link href="/notifications">{tr('كل الإشعارات')}</Link>
      </div>
      {items === null ? (
        <Loading />
      ) : failed ? (
        <>
          <Alert tone="bad" title={tr('تعذّر تحميل ما ينتظرك.')} />
          <button type="button" className="t-btn t-btn-secondary" onClick={() => void load()}>
            {tr('إعادة المحاولة')}
          </button>
        </>
      ) : items.length === 0 ? (
        <Empty title={tr('لا شيء ينتظرك الآن')}>
          {tr('ستظهر هنا الموافقات والتنبيهات الجديدة.')}
        </Empty>
      ) : (
        <ul>
          {items.map((d) => (
            <li key={d.key}>
              <span className="t-grow">
                <span>{d.title}</span>
                {d.note ? <small>{d.note}</small> : null}
              </span>
              <Link href={d.href} aria-label={`${d.action}: ${d.title}`}>
                {d.action}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
