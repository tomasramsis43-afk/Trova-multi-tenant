'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { ConfirmDialog, Messages, useAction, useLoad } from '../../../../components/sales/common';
import { PAGE_SLUG, SITE, slugInput, type SitePage } from '../../../../components/site-admin/data';
import { Check, TextArea } from '../../../../components/site-admin/fields';
import { Dialog, Empty, Field, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { tr } from '../../../../lib/i18n';

const PAGES = `${SITE}/pages`;
const MAX_PAGES = 20;

const TEMPLATES = [
  {
    slug: 'returns-policy',
    title: 'سياسة الاسترجاع والاستبدال',
    body: '[اكتب هنا سياستك: المدة المسموحة للاسترجاع أو الاستبدال، وحالة المنتج المطلوبة، وطريقة رد المبلغ، ومن يتحمل تكلفة الشحن.]',
  },
  {
    slug: 'privacy-policy',
    title: 'سياسة الخصوصية',
    body: '[اكتب هنا سياستك: البيانات التي تجمعها من الزوار والعملاء، ولماذا، ومن يطلع عليها، ومدة حفظها، وكيف يطلبون حذفها.]',
  },
  {
    slug: 'shipping',
    title: 'الشحن والتوصيل',
    body: '[اكتب هنا تفاصيل الشحن: المناطق التي تخدمها، ومدة التوصيل، والرسوم، والاستلام من المحل.]',
  },
];

interface Draft {
  id: string | null;
  slug: string;
  title: string;
  body: string;
  isPublished: boolean;
}
const EMPTY: Draft = { id: null, slug: '', title: '', body: '', isPublished: false };

export default function SitePagesPage() {
  const { access } = useSession();
  const manage = can(access, 'website.site.manage');
  const list = useLoad(() => api<SitePage[]>(PAGES), 'pages');
  const { busy, error, notice, run } = useAction();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [removing, setRemoving] = useState<SitePage | null>(null);
  const pages = [...(list.data ?? [])].sort((a, b) => a.position - b.position);
  const unused = TEMPLATES.filter((t) => !pages.some((p) => p.slug === t.slug));

  async function act(fn: () => Promise<string | void>) {
    const ok = await run(fn);
    if (ok) {
      setDraft(null);
      setRemoving(null);
    }
    list.reload();
  }

  const slugOk = draft ? PAGE_SLUG.test(draft.slug) : false;
  const valid = Boolean(draft && slugOk && draft.title.trim() && draft.body.trim());

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!draft || !valid) return;
    const { id, ...rest } = draft;
    const body = { ...rest, title: draft.title.trim() };
    await act(async () => {
      await api(id ? `${PAGES}/${id}` : PAGES, { method: id ? 'PATCH' : 'POST', body });
      return tr('حُفظت الصفحة.');
    });
  }

  function shift(i: number, by: 1 | -1) {
    const a = pages[i]!;
    const b = pages[i + by]!;
    // Equal positions would not move by swapping them.
    const [to, from] = a.position === b.position ? [i + by, i] : [b.position, a.position];
    void act(async () => {
      await api(`${PAGES}/${a.id}`, { method: 'PATCH', body: { position: to } });
      await api(`${PAGES}/${b.id}`, { method: 'PATCH', body: { position: from } });
    });
  }

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('صفحات الموقع')}</h1>
          <p>{tr('صفحات نصية مثل السياسات. يظهر للزوار المنشور منها فقط.')}</p>
        </div>
        {manage ? (
          <div className="t-actions">
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={pages.length >= MAX_PAGES}
              onClick={() => setDraft(EMPTY)}
            >
              {tr('صفحة جديدة')}
            </button>
          </div>
        ) : null}
      </div>
      <Messages error={list.error ?? (draft || removing ? null : error)} notice={notice} />
      {manage && list.data && unused.length ? (
        <div className="t-row" role="group" aria-label={tr('صفحات مقترحة')}>
          <span className="t-muted">{tr('صفحات مقترحة:')}</span>
          {unused.map((t) => (
            <button
              key={t.slug}
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => setDraft({ ...EMPTY, ...t })}
            >
              {tr(t.title)}
            </button>
          ))}
        </div>
      ) : null}
      {!list.data ? (
        list.error ? null : (
          <Loading />
        )
      ) : (
        <section className="t-panel">
          {pages.length ? (
            <ol className="t-list">
              {pages.map((p, i) => (
                <li key={p.id} className="t-list-row web-row">
                  <span className="web-main">
                    <b>{p.title}</b>
                    <br />
                    <span className="t-muted web-url">{p.slug}</span>
                  </span>
                  <span className={`t-badge ${p.isPublished ? 'is-ok' : ''}`}>
                    {p.isPublished ? tr('منشورة') : tr('غير منشورة')}
                  </span>
                  {manage ? (
                    <span className="t-row">
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm"
                        aria-label={tr('تقديم {title}', { title: p.title })}
                        disabled={busy || i === 0}
                        onClick={() => shift(i, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm"
                        aria-label={tr('تأخير {title}', { title: p.title })}
                        disabled={busy || i === pages.length - 1}
                        onClick={() => shift(i, 1)}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="t-btn t-btn-secondary t-btn-sm"
                        aria-label={`${p.isPublished ? tr('إخفاء') : tr('نشر')} ${p.title}`}
                        disabled={busy}
                        onClick={() =>
                          void act(async () => {
                            await api(`${PAGES}/${p.id}`, {
                              method: 'PATCH',
                              body: { isPublished: !p.isPublished },
                            });
                          })
                        }
                      >
                        {p.isPublished ? tr('إخفاء') : tr('نشر')}
                      </button>
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm"
                        aria-label={tr('تعديل {title}', { title: p.title })}
                        onClick={() =>
                          setDraft({
                            id: p.id,
                            slug: p.slug,
                            title: p.title,
                            body: p.body,
                            isPublished: p.isPublished,
                          })
                        }
                      >
                        {tr('تعديل')}
                      </button>
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm"
                        aria-label={tr('حذف {title}', { title: p.title })}
                        onClick={() => setRemoving(p)}
                      >
                        {tr('حذف')}
                      </button>
                    </span>
                  ) : null}
                </li>
              ))}
            </ol>
          ) : (
            <Empty title={tr('لا توجد صفحات بعد')} icon="info">
              {tr('الصفحات تحتاج موقعًا محفوظًا.')} <Link href="/site">{tr('افتح الموقع')}</Link>
            </Empty>
          )}
        </section>
      )}
      {draft ? (
        <Dialog
          wide
          title={draft.id ? tr('تعديل الصفحة') : tr('صفحة جديدة')}
          onClose={() => setDraft(null)}
          footer={
            <>
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setDraft(null)}>
                {tr('إلغاء')}
              </button>
              <button
                type="submit"
                form="page-form"
                className="t-btn t-btn-primary"
                disabled={busy || !valid}
              >
                {tr('حفظ الصفحة')}
              </button>
            </>
          }
        >
          <Messages error={error} />
          <form id="page-form" onSubmit={save} style={{ display: 'grid', gap: 12 }}>
            <Field
              label={tr('عنوان الصفحة')}
              required
              maxLength={120}
              value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            />
            <Field
              label={tr('رابط الصفحة (بالإنجليزية)')}
              dir="ltr"
              required
              maxLength={60}
              value={draft.slug}
              error={
                !draft.slug || slugOk
                  ? null
                  : tr('حروف إنجليزية صغيرة وأرقام وشرطات، حرفان على الأقل.')
              }
              onChange={(e) => setDraft({ ...draft, slug: slugInput(e.target.value) })}
            />
            <TextArea
              label={tr('نص الصفحة')}
              hint={tr('النص من كتابتك ومسؤوليتك. استبدل ما بين القوسين بسياستك.')}
              required
              maxLength={20000}
              rows={12}
              value={draft.body}
              onChange={(e) => setDraft({ ...draft, body: e.target.value })}
            />
            <Check
              label={tr('منشورة للزوار')}
              checked={draft.isPublished}
              onChange={(isPublished) => setDraft({ ...draft, isPublished })}
            />
          </form>
        </Dialog>
      ) : null}
      {removing ? (
        <ConfirmDialog
          title={tr('حذف الصفحة')}
          confirm={tr('حذف')}
          danger
          busy={busy}
          onClose={() => setRemoving(null)}
          onConfirm={() =>
            void act(async () => {
              await api(`${PAGES}/${removing.id}`, { method: 'DELETE' });
              return tr('حُذفت الصفحة.');
            })
          }
        >
          {tr('ستُحذف صفحة «{title}» ونصها.', { title: removing.title })}
        </ConfirmDialog>
      ) : null}
    </>
  );
}
