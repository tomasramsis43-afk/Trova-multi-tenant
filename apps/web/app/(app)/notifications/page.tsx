'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Icon } from '../../../components/icon';
import { Alert, Empty, Loading } from '../../../components/ui';
import { api } from '../../../lib/api';
import { messageFor } from '../../../lib/errors';
import { formatDateTime } from '../../../lib/format';
import { noticeHref } from '../../../lib/nav';
import { useSession } from '../../../lib/session';
import type { NotificationItem } from '../../../lib/types';
import { tr, isEn } from '../../../lib/i18n';

function changed() {
  window.dispatchEvent(new Event('trova:notifications-changed'));
}

export default function NotificationsPage() {
  const { access } = useSession();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [data, setData] = useState<{ unreadCount: number; items: NotificationItem[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api(`/v1/notifications?limit=100${unreadOnly ? '&unread=true' : ''}`));
      setError(null);
    } catch (err) {
      setError(messageFor(err));
    }
  }, [unreadOnly]);

  useEffect(() => {
    void load();
  }, [load, access.companyId]);

  async function markRead(id: string) {
    try {
      await api(`/v1/notifications/${id}/read`, { method: 'POST' });
      changed();
      await load();
    } catch (err) {
      setError(messageFor(err));
    }
  }

  async function markAll() {
    try {
      await api('/v1/notifications/read-all', { method: 'POST' });
      changed();
      await load();
    } catch (err) {
      setError(messageFor(err));
    }
  }

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('الإشعارات')}</h1>
          <p className="t-muted">
            {data
              ? data.unreadCount
                ? tr('{n} غير مقروءة', { n: data.unreadCount })
                : tr('قرأت كل الإشعارات')
              : ' '}
          </p>
        </div>
        <div className="t-row t-push">
          <div className="t-seg" role="group" aria-label={tr('عرض')}>
            <button type="button" aria-pressed={!unreadOnly} onClick={() => setUnreadOnly(false)}>
              {tr('الكل')}
            </button>
            <button type="button" aria-pressed={unreadOnly} onClick={() => setUnreadOnly(true)}>
              {tr('غير المقروءة')}
            </button>
          </div>
          <button
            type="button"
            className="t-btn t-btn-secondary"
            onClick={markAll}
            disabled={!data?.unreadCount}
          >
            {tr('تحديد الكل كمقروء')}
          </button>
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      <section className="t-panel" aria-label={tr('قائمة الإشعارات')}>
        {!data ? (
          <Loading />
        ) : data.items.length === 0 ? (
          <Empty
            title={unreadOnly ? tr('لا توجد إشعارات غير مقروءة') : tr('لا توجد إشعارات بعد')}
            icon="bell"
          >
            {tr('نرسل لك هنا ما يحتاج انتباهك، مثل طلبات الموافقة وتغييرات الاشتراك.')}
          </Empty>
        ) : (
          <ul className="t-list">
            {data.items.map((n) => (
              <li key={n.id} className="t-list-row" data-unread={!n.readAt}>
                <span className="t-ico-tile">
                  <Icon name="bell" size={16} />
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 700 }}>
                    {!n.readAt ? <span className="t-sr">{tr('غير مقروء:')} </span> : null}
                    {(isEn() && n.titleEn) || n.titleAr}
                  </div>
                  {n.bodyAr ? (
                    <div className="t-muted" style={{ fontSize: 13 }}>
                      {(isEn() && n.bodyEn) || n.bodyAr}
                    </div>
                  ) : null}
                  <div className="t-faint" style={{ fontSize: 12 }}>
                    {formatDateTime(n.createdAt)}
                  </div>
                </div>
                <div className="t-row">
                  {n.link ? (
                    <Link
                      className="t-btn t-btn-ghost t-btn-sm"
                      href={noticeHref(n.link)}
                      onClick={() => !n.readAt && void markRead(n.id)}
                    >
                      {tr('فتح')}
                    </Link>
                  ) : null}
                  {!n.readAt ? (
                    <button
                      type="button"
                      className="t-btn t-btn-secondary t-btn-sm"
                      onClick={() => markRead(n.id)}
                    >
                      {tr('مقروء')}
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
