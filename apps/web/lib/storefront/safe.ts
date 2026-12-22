// Everything a company typed is untrusted: path parts, links and the accent colour.

const SITE_SLUG = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
const PAGE_SLUG = /^[a-z0-9][a-z0-9-]{0,58}[a-z0-9]$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isSiteSlug = (v: string) => SITE_SLUG.test(v);
export const isPageSlug = (v: string) => PAGE_SLUG.test(v);
export const isUuid = (v: string) => UUID.test(v);

export const publicPath = (slug: string) => `/v1/public/sites/${encodeURIComponent(slug)}`;

export const imageUrl = (slug: string, id: string | null | undefined) =>
  id && isUuid(id) ? `${publicPath(slug)}/images/${id}` : null;

/** Only https, tel and mailto ever reach an href. */
export function safeHref(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = value.trim();
  if (/^tel:\+?\d{5,20}$/.test(v)) return v;
  if (/^mailto:[^\s@?&#<>"]+@[^\s@?&#<>"]+\.[^\s@?&#<>"]+$/.test(v)) return v;
  if (!/^https:\/\//i.test(v)) return null;
  try {
    const url = new URL(v);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

/** Arabic-Indic and Persian digits, which phone keyboards here type, as Western ones. */
export const westernDigits = (v: string) =>
  v.replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) & 0xf));

export const PHONE = /^\+?[0-9 ()-]{6,20}$/;

export function telHref(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const v = westernDigits(phone).replace(/[^\d+]/g, '');
  return safeHref(`tel:${v}`);
}

/** wa.me needs the country code; local Saudi and Egyptian mobiles get theirs. */
export function whatsappHref(number: string | null | undefined): string | null {
  if (!number) return null;
  const raw = westernDigits(number).trim();
  let d = raw.replace(/\D/g, '');
  if (!raw.startsWith('+')) {
    if (d.startsWith('00')) d = d.slice(2);
    else if (/^05\d{8}$/.test(d)) d = `966${d.slice(1)}`;
    else if (/^01\d{9}$/.test(d)) d = `20${d.slice(1)}`;
  }
  return d.length >= 6 ? `https://wa.me/${d}` : null;
}

export const mailHref = (email: string | null | undefined) =>
  email ? safeHref(`mailto:${email.trim()}`) : null;

type Rgb = [number, number, number];

const rgb = (hex: string): Rgb => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
];

function luminance([r, g, b]: Rgb): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function contrast(a: string, b: string): number {
  const x = luminance(rgb(a));
  const y = luminance(rgb(b));
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** The grey band behind some sections: accent text must be readable on it too. */
export const BAND = '#f4f5f7';
const FALLBACK = '#1f4e79';

export function accentColors(input: string): { accent: string; on: string; ink: string } {
  const accent = /^#[0-9a-f]{6}$/i.test(input) ? input.toLowerCase() : FALLBACK;
  const on = contrast(accent, '#ffffff') >= contrast(accent, '#000000') ? '#ffffff' : '#000000';
  let ink = accent;
  for (let k = 0.95; contrast(ink, BAND) < 4.5 && k >= 0; k -= 0.05) {
    ink = `#${rgb(accent)
      .map((c) =>
        Math.round(c * k)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')}`;
  }
  return { accent, on, ink };
}
