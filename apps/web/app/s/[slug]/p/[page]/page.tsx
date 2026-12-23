import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { isPageSlug } from '../../../../../lib/storefront/safe';
import { publicGet } from '../../../../../lib/storefront/server';

type Props = { params: Promise<{ slug: string; page: string }> };

const getPage = cache((slug: string, page: string) => {
  if (!isPageSlug(page)) notFound();
  return publicGet<{ title: string; body: string }>(slug, `/pages/${encodeURIComponent(page)}`);
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug, page } = await params;
  const data = await getPage(slug, page);
  return { title: data.title, description: data.body.slice(0, 160) };
}

export default async function SitePage({ params }: Props) {
  const { slug, page } = await params;
  const data = await getPage(slug, page);
  return (
    <article className="st-section st-wrap st-article">
      <h1 className="st-h1">{data.title}</h1>
      <p className="st-text">{data.body}</p>
    </article>
  );
}
