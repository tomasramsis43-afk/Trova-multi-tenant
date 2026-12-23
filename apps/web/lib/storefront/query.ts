// The catalogue filters as they appear in the URL. Shared by server and client code.

export interface Filters {
  category: string;
  q: string;
  sort: string;
}

export const SORTS: [string, string][] = [
  ['position', 'المقترح'],
  ['new', 'الأحدث'],
  ['price_asc', 'السعر: من الأقل'],
  ['price_desc', 'السعر: من الأعلى'],
];

export function productQuery(f: Filters, offset = 0): string {
  const p = new URLSearchParams();
  if (f.category) p.set('category', f.category);
  if (f.q) p.set('q', f.q);
  if (f.sort !== 'position') p.set('sort', f.sort);
  if (offset) p.set('offset', String(offset));
  const s = p.toString();
  return s ? `?${s}` : '';
}
