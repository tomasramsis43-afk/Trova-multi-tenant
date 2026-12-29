'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { startTour } from '../../../components/shell/tour';
import { Empty, Loading } from '../../../components/ui';
import { articlesForScreen, topicsFor, type Article } from '../../../lib/help/articles';
import { useSession } from '../../../lib/session';
import { tr } from '../../../lib/i18n';

function List({ articles }: { articles: Article[] }) {
  return (
    <div className="t-panel-b" style={{ display: 'grid', gap: 10 }}>
      {articles.map((a) => (
        <div key={a.id}>
          <Link href={`/help/${a.id}`}>{a.title}</Link>
          <span className="t-sub">{a.summary}</span>
        </div>
      ))}
    </div>
  );
}

function HelpCenter() {
  const { access } = useSession();
  const from = useSearchParams().get('from');
  const [q, setQ] = useState('');
  const topics = topicsFor(access, q);
  const here = from && !q ? articlesForScreen(access, from) : [];

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('مركز المساعدة')}</h1>
          <p className="t-muted">{tr('شروحات قصيرة، وتذاكر دعم إذا احتجت إلى مساعدة منا.')}</p>
        </div>
        <div className="t-row t-push">
          <button type="button" className="t-btn t-btn-secondary" onClick={startTour}>
            {tr('جولة تعريفية')}
          </button>
          <Link className="t-btn t-btn-primary" href="/help/tickets">
            {tr('تذاكر الدعم')}
          </Link>
        </div>
      </div>
      <div className="t-field">
        <label className="t-label" htmlFor="help-q">
          {tr('ابحث في المساعدة')}
        </label>
        <input
          id="help-q"
          className="t-input"
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      {here.length ? (
        <section className="t-panel" aria-label={tr('عن الشاشة الحالية')}>
          <div className="t-panel-h">
            <h2>{tr('عن الشاشة التي كنت فيها')}</h2>
          </div>
          <List articles={here} />
        </section>
      ) : null}
      {topics.map((t) => (
        <section className="t-panel" key={t.id}>
          <div className="t-panel-h">
            <h2>{t.title}</h2>
          </div>
          <List articles={t.articles} />
        </section>
      ))}
      {topics.length === 0 ? (
        <Empty title={tr('لا توجد مقالة بهذا المعنى')} icon="info">
          {tr('جرّب كلمة أخرى، أو')} <Link href="/help/tickets">{tr('افتح تذكرة دعم')}</Link>.
        </Empty>
      ) : null}
    </>
  );
}

export default function HelpPage() {
  return (
    <Suspense fallback={<Loading />}>
      <HelpCenter />
    </Suspense>
  );
}
