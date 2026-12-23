'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Empty } from '../../../../components/ui';
import { topicsFor } from '../../../../lib/help/articles';
import { useSession } from '../../../../lib/session';
import { tr } from '../../../../lib/i18n';

export default function ArticlePage() {
  const { access } = useSession();
  const { id } = useParams<{ id: string }>();
  const article = topicsFor(access)
    .flatMap((t) => t.articles)
    .find((a) => a.id === id);

  if (!article) {
    return (
      <Empty title={tr('المقالة غير موجودة')} icon="info">
        <Link href="/help">{tr('كل المقالات')}</Link>
      </Empty>
    );
  }
  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{article.title}</h1>
          <p className="t-muted">{article.summary}</p>
        </div>
        <div className="t-row t-push">
          <Link className="t-btn t-btn-ghost" href="/help">
            {tr('كل المقالات')}
          </Link>
        </div>
      </div>
      <section className="t-panel">
        <div className="t-panel-b">
          <ol style={{ display: 'grid', gap: 8, margin: 0, paddingInlineStart: 20 }}>
            {article.steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
          {article.notes?.map((n) => (
            <p key={n} className="t-muted">
              {n}
            </p>
          ))}
        </div>
      </section>
      <p className="t-muted">
        {tr('لم تجد ما تحتاجه؟')} <Link href="/help/tickets">{tr('افتح تذكرة دعم')}</Link>.
      </p>
    </>
  );
}
