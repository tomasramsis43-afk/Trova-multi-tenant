'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Icon } from '../../components/icon';
import { Empty, Loading } from '../../components/ui';
import { api } from '../../lib/api';
import { isOn, READY } from '../../lib/apps';
import {
  currencyLabel,
  daysText,
  daysUntil,
  formatAmount,
  formatDate,
  formatDateTime,
} from '../../lib/format';
import { can, safeNext, visibleScreens } from '../../lib/nav';
import { useSession } from '../../lib/session';
import type { NotificationItem } from '../../lib/types';

const STATUS_LABEL: Record<string, string> = {
  trialing: 'فترة تجريبية',
  active: 'نشط',
  past_due: 'متأخر السداد',
  suspended: 'متوقف',
  cancelled: 'ملغي',
};

interface Summary {
  salesToday: string;
  salesMonth: string;
  profitMonth: string;
  purchasesMonth: string;
  receivable: string;
  payable: string;
  cash: string;
}

const FIGURES: [keyof Summary, string][] = [
  ['salesToday', 'مبيعات اليوم'],
  ['salesMonth', 'مبيعات الشهر'],
  ['profitMonth', 'ربح مبيعات الشهر'],
  ['purchasesMonth', 'مشتريات الشهر'],
  ['receivable', 'مستحق على العملاء'],
  ['payable', 'مستحق للموردين'],
  ['cash', 'الصندوق والبنك'],
];

function Figures() {
  const { access } = useSession();
  const [summary, setSummary] = useState<Summary | null>(null);
  useEffect(() => {
    let stop = false;
    setSummary(null);
    // The day where the user sits, not the day in UTC.
    const now = new Date();
    const date = new Date(now.getTime() - now.getTimezoneOffset() * 60_000)
      .toISOString()
      .slice(0, 10);
    api<Summary>(`/v1/accounting/reports/summary?date=${date}`)
      .then((s) => !stop && setSummary(s))
      // An older server, or the accounting app off: the page works without the figures.
      .catch(() => undefined);
    return () => {
      stop = true;
    };
  }, [access.companyId]);
  if (!summary?.salesToday) return null;
  return (
    <section className="t-panel t-stats" aria-label="أرقام الشركة">
      {FIGURES.map(([key, label]) => (
        <div className="t-stat" key={key}>
          <span className="t-stat-l">{label}</span>
          <span className="t-stat-v" style={{ fontSize: 'var(--fs-22)' }}>
            <span className="t-num">{formatAmount(summary[key])}</span>
          </span>
        </div>
      ))}
    </section>
  );
}

export default function HomePage() {
  const { me, access } = useSession();
  const [items, setItems] = useState<NotificationItem[] | null>(null);
  const shortcuts = visibleScreens(access).filter(
    (s) => s.group !== 'home' && s.group !== 'account',
  );
  const sub = access.subscription;

  useEffect(() => {
    api<{ items: NotificationItem[] }>('/v1/notifications?unread=true&limit=5')
      .then((r) => setItems(r.items))
      .catch(() => setItems([]));
  }, [access.companyId]);

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{access.company.tradeName ?? access.company.legalName}</h1>
          <p className="t-muted">
            {me.user.email}، العملة الأساسية {currencyLabel(access.company.baseCurrency)}
          </p>
        </div>
      </div>

      <section className="t-panel t-stats" aria-label="حالة الشركة">
        <div className="t-stat">
          <span className="t-stat-l">الاشتراك</span>
          <span className="t-stat-v" style={{ fontSize: 'var(--fs-22)' }}>
            {STATUS_LABEL[sub.status] ?? sub.status}
          </span>
          <span className="t-stat-n">
            {sub.status === 'trialing' && sub.trialEndsAt
              ? `تنتهي ${formatDate(sub.trialEndsAt)}، بعد ${daysText(daysUntil(sub.trialEndsAt))}`
              : sub.writable
                ? 'كل الشاشات متاحة'
                : 'العرض والتصدير فقط'}
          </span>
        </div>
        <div className="t-stat">
          <span className="t-stat-l">الأقسام المفعّلة</span>
          <span className="t-stat-v">
            <span className="t-num">{READY.filter((a) => isOn(a, access.modules)).length}</span>
          </span>
          <span className="t-stat-n">من {READY.length} أقسام متاحة</span>
        </div>
        <div className="t-stat">
          <span className="t-stat-l">شركاتك</span>
          <span className="t-stat-v">
            <span className="t-num">{me.companies.length}</span>
          </span>
          <span className="t-stat-n">بدّل بينها من أعلى الشاشة</span>
        </div>
      </section>

      {can(access, 'accounting.reports.view') ? <Figures /> : null}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
        <section className="t-panel" style={{ flex: '2 1 420px' }} aria-labelledby="h-attn">
          <div className="t-panel-h">
            <h2 id="h-attn">يحتاج انتباهك</h2>
            <Link
              className="t-push"
              href="/notifications"
              style={{ fontSize: 13, fontWeight: 700 }}
            >
              كل الإشعارات
            </Link>
          </div>
          {items === null ? (
            <Loading />
          ) : items.length === 0 ? (
            <Empty title="لا شيء ينتظرك الآن" icon="check">
              ستظهر هنا الموافقات والتنبيهات الجديدة.
            </Empty>
          ) : (
            <ul className="t-list">
              {items.map((n) => (
                <li key={n.id} className="t-list-row">
                  <span className="t-ico-tile">
                    <Icon name="bell" size={16} />
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 700 }}>{n.titleAr}</div>
                    {n.bodyAr ? (
                      <div className="t-muted" style={{ fontSize: 13 }}>
                        {n.bodyAr}
                      </div>
                    ) : null}
                    <div className="t-faint" style={{ fontSize: 12 }}>
                      {formatDateTime(n.createdAt)}
                    </div>
                  </div>
                  {n.link ? (
                    <Link className="t-btn t-btn-ghost t-btn-sm" href={safeNext(n.link)}>
                      فتح
                    </Link>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="t-panel" style={{ flex: '1 1 300px' }} aria-labelledby="h-go">
          <div className="t-panel-h">
            <h2 id="h-go">اختصارات</h2>
            <span className="t-kbd t-push">Ctrl K</span>
          </div>
          {shortcuts.length === 0 ? (
            <Empty title="لا توجد شاشات متاحة لك بعد" icon="info">
              اطلب من مالك الشركة صلاحية الوحدات التي تعمل عليها.
            </Empty>
          ) : (
            <nav
              className="t-panel-b"
              aria-label="اختصارات"
              style={{ display: 'flex', flexDirection: 'column', gap: 2 }}
            >
              {shortcuts.map((s) => (
                <Link key={s.id} className="t-modlink" href={s.href}>
                  <span>{s.title}</span>
                </Link>
              ))}
            </nav>
          )}
        </section>
      </div>
    </>
  );
}
