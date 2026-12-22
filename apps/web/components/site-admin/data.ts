export const SITE = '/v1/site';

export type SocialKey = 'instagram' | 'x' | 'facebook' | 'tiktok' | 'snapchat' | 'youtube';

export interface Service {
  title: string;
  text: string;
  imageId: string | null;
}
export interface Site {
  slug: string;
  isPublished: boolean;
  name: string;
  tagline: string | null;
  about: string | null;
  accent: string;
  logoId: string | null;
  coverId: string | null;
  services: Service[];
  phone: string | null;
  whatsapp: string | null;
  email: string | null;
  address: string | null;
  mapUrl: string | null;
  hours: string | null;
  social: Partial<Record<SocialKey, string | null>>;
  showLegal: boolean;
  contactForm: boolean;
  updatedAt: string;
}
export interface SitePage {
  id: string;
  slug: string;
  title: string;
  body: string;
  isPublished: boolean;
  position: number;
}
export interface SiteMessage {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  body: string;
  isDone: boolean;
  createdAt: string;
}

export const ACCENTS: [string, string][] = [
  ['#0a63d1', 'أزرق'],
  ['#0f766e', 'فيروزي'],
  ['#15803d', 'أخضر'],
  ['#b45309', 'كهرماني'],
  ['#c2410c', 'برتقالي'],
  ['#b91c1c', 'أحمر'],
  ['#be185d', 'وردي'],
  ['#6d28d9', 'بنفسجي'],
];

/** The hosts each link may point at; the server checks the same. */
export const SOCIAL: [SocialKey, string, string[]][] = [
  ['instagram', 'إنستغرام', ['instagram.com']],
  ['x', 'إكس (تويتر)', ['x.com', 'twitter.com']],
  ['facebook', 'فيسبوك', ['facebook.com', 'fb.com']],
  ['tiktok', 'تيك توك', ['tiktok.com']],
  ['snapchat', 'سناب شات', ['snapchat.com']],
  ['youtube', 'يوتيوب', ['youtube.com', 'youtu.be']],
];
export const MAP_HOSTS = [
  'google.com',
  'goo.gl',
  'maps.app.goo.gl',
  'openstreetmap.org',
  'maps.apple.com',
];

export function httpsOn(value: string, hosts: string[]): boolean {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && hosts.some((h) => u.host === h || u.host.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

export const SITE_SLUG = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
export const PAGE_SLUG = /^[a-z0-9][a-z0-9-]{0,58}[a-z0-9]$/;
export const PHONE = /^\+?[0-9 ()-]{6,20}$/;

export const slugInput = (value: string) => value.toLowerCase().replace(/[\s_]+/g, '-');

const DIAL: Record<string, string> = { SA: '966', EG: '20' };

/** wa.me wants the country code and digits only; a local number takes the company's country. */
export function waLink(phone: string, countryCode: string): string {
  let digits = phone.replace(/\D/g, '');
  if (!phone.trim().startsWith('+')) {
    if (digits.startsWith('00')) digits = digits.slice(2);
    else if (digits.startsWith('0') && DIAL[countryCode])
      digits = DIAL[countryCode] + digits.slice(1);
  }
  return `https://wa.me/${digits}`;
}

export const telLink = (phone: string) => `tel:${phone.replace(/[^\d+]/g, '')}`;
