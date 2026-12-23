// Reads for the server components. The API host sleeps when idle, so a failure here is
// usually temporary: only a real 404 means "not there".

import { notFound } from 'next/navigation';
import { cache } from 'react';
import { isSiteSlug, publicPath } from './safe';
import type { PublicSite } from './types';

const origin = () => (process.env.API_ORIGIN ?? 'http://localhost:4000').replace(/\/+$/, '');

export async function publicGet<T>(slug: string, path = ''): Promise<T> {
  if (!isSiteSlug(slug)) notFound();
  const res = await fetch(`${origin()}${publicPath(slug)}${path}`, { next: { revalidate: 60 } });
  if (res.status === 404) notFound();
  if (!res.ok) throw new Error(`public API ${res.status}`);
  return (await res.json()) as T;
}

export const getSite = cache((slug: string) => publicGet<PublicSite>(slug));
