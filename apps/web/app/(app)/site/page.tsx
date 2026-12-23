'use client';

import QRCode from 'qrcode';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Messages, useAction, useLoad } from '../../../components/sales/common';
import {
  ACCENTS,
  httpsOn,
  MAP_HOSTS,
  PHONE,
  SITE,
  SITE_SLUG,
  slugInput,
  SOCIAL,
  type Service,
  type Site,
  type SocialKey,
} from '../../../components/site-admin/data';
import { Check, ImageField, TextArea } from '../../../components/site-admin/fields';
import { Alert, Field, Loading } from '../../../components/ui';
import { api } from '../../../lib/api';
import { can } from '../../../lib/nav';
import { useSession } from '../../../lib/session';
import { tr } from '../../../lib/i18n';

const IMAGES = `${SITE}/images`;
const MAX_SERVICES = 12;

interface ServiceRow {
  key: number;
  title: string;
  text: string;
  imageId: string | null;
}
let serviceKey = 0;

function toForm(site: Site | null, name: string) {
  return {
    slug: site?.slug ?? '',
    isPublished: site?.isPublished ?? false,
    name: site?.name ?? name.slice(0, 80),
    tagline: site?.tagline ?? '',
    about: site?.about ?? '',
    accent: site?.accent ?? ACCENTS[0]![0],
    logoId: site?.logoId ?? null,
    coverId: site?.coverId ?? null,
    services: (site?.services ?? []).map((s): ServiceRow => ({
      key: ++serviceKey,
      title: s.title,
      text: s.text,
      imageId: s.imageId,
    })),
    phone: site?.phone ?? '',
    whatsapp: site?.whatsapp ?? '',
    email: site?.email ?? '',
    address: site?.address ?? '',
    mapUrl: site?.mapUrl ?? '',
    hours: site?.hours ?? '',
    social: Object.fromEntries(SOCIAL.map(([k]) => [k, site?.social?.[k] ?? ''])) as Record<
      SocialKey,
      string
    >,
    showLegal: site?.showLegal ?? true,
    contactForm: site?.contactForm ?? true,
  };
}
type Form = ReturnType<typeof toForm>;

const nullable = (v: string) => v.trim() || null;

function toBody(f: Form) {
  return {
    slug: f.slug,
    isPublished: f.isPublished,
    name: f.name.trim(),
    tagline: nullable(f.tagline),
    about: nullable(f.about),
    accent: f.accent,
    logoId: f.logoId,
    coverId: f.coverId,
    services: f.services.map((s): Service => ({
      title: s.title.trim(),
      text: s.text.trim(),
      imageId: s.imageId,
    })),
    phone: nullable(f.phone),
    whatsapp: nullable(f.whatsapp),
    email: nullable(f.email),
    address: nullable(f.address),
    mapUrl: nullable(f.mapUrl),
    hours: nullable(f.hours),
    social: Object.fromEntries(
      Object.entries(f.social)
        .filter(([, v]) => v.trim())
        .map(([k, v]) => [k, v.trim()]),
    ),
    showLegal: f.showLegal,
    contactForm: f.contactForm,
  };
}

function problems(f: Form) {
  const phone = (v: string) => (!v.trim() || PHONE.test(v.trim()) ? null : tr('رقم غير صحيح'));
  return {
    slug:
      !f.slug || SITE_SLUG.test(f.slug)
        ? null
        : tr('من 3 إلى 40 حرفًا إنجليزيًا صغيرًا أو رقمًا أو شرطة، ولا يبدأ أو ينتهي بشرطة.'),
    phone: phone(f.phone),
    whatsapp: phone(f.whatsapp),
    mapUrl:
      !f.mapUrl.trim() || httpsOn(f.mapUrl.trim(), MAP_HOSTS)
        ? null
        : tr('رابط https من خرائط جوجل أو آبل أو OpenStreetMap.'),
    social: Object.fromEntries(
      SOCIAL.map(([k, label, hosts]) => [
        k,
        !f.social[k].trim() || httpsOn(f.social[k].trim(), hosts)
          ? null
          : tr('رابط https من {label}.', { label: tr(label) }),
      ]),
    ) as Record<SocialKey, string | null>,
  };
}

export default function SitePage() {
  const { access } = useSession();
  const loaded = useLoad(async () => ({ site: await api<Site | null>(SITE) }), 'site');
  if (!loaded.data) {
    return loaded.error ? <Alert tone="bad" title={loaded.error} /> : <Loading />;
  }
  if (!loaded.data.site && !can(access, 'website.site.manage')) {
    return <Alert tone="info" title={tr('لم يُنشأ موقع الشركة بعد.')} />;
  }
  return <Editor initial={loaded.data.site} />;
}

function Editor({ initial }: { initial: Site | null }) {
  const { access } = useSession();
  const manage = can(access, 'website.site.manage');
  const [first] = useState(() =>
    toForm(initial, access.company.tradeName ?? access.company.legalName),
  );
  const [form, setForm] = useState<Form>(first);
  /** What the server holds; empty until the site is first saved. */
  const [saved, setSaved] = useState(() => ({
    slug: initial?.slug ?? '',
    body: initial ? JSON.stringify(toBody(first)) : '',
  }));
  const { busy, error, notice, run } = useAction();
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const body = useMemo(() => toBody(form), [form]);
  const dirty = JSON.stringify(body) !== saved.body;
  // A first visit left untouched is not worth a warning.
  const untouched = !saved.body && JSON.stringify(body) === JSON.stringify(toBody(first));
  const unsaved = manage && dirty && !untouched;
  const bad = problems(form);
  const valid =
    SITE_SLUG.test(form.slug) &&
    Boolean(body.name) &&
    body.services.every((s) => s.title) &&
    !bad.phone &&
    !bad.whatsapp &&
    !bad.mapUrl &&
    Object.values(bad.social).every((v) => !v);

  useEffect(() => {
    if (!unsaved) return;
    const leaving = (e: BeforeUnloadEvent) => e.preventDefault();
    // In-app links do not unload the page, so ask before the router takes the click.
    const click = (e: MouseEvent) => {
      const a = (e.target as Element).closest?.('a[href^="/"]');
      if (!a || a.getAttribute('target') === '_blank') return;
      if (!window.confirm(tr('توجد تغييرات غير محفوظة. هل تريد المغادرة بدون حفظ؟'))) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('beforeunload', leaving);
    document.addEventListener('click', click, true);
    return () => {
      window.removeEventListener('beforeunload', leaving);
      document.removeEventListener('click', click, true);
    };
  }, [unsaved]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    await run(async () => {
      await api(SITE, { method: 'PUT', body });
      setSaved({ slug: body.slug, body: JSON.stringify(body) });
      return tr('حُفظ الموقع. قد يحتاج ظهور التغيير للزوار إلى دقيقة.');
    });
  }

  const services = form.services;
  const setService = (key: number, patch: Partial<ServiceRow>) =>
    setForm((f) => ({
      ...f,
      services: f.services.map((s) => (s.key === key ? { ...s, ...patch } : s)),
    }));
  function shift(i: number, by: 1 | -1) {
    const next = [...services];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    set({ services: next });
  }

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('الموقع')}</h1>
          <p>{tr('موقع تعريفي بشركتك على عنوان عام يراه أي زائر.')}</p>
        </div>
      </div>
      <form className="web-form" onSubmit={save} noValidate>
        <fieldset disabled={!manage} style={{ display: 'contents' }}>
          <Address
            slug={form.slug}
            error={bad.slug}
            published={form.isPublished}
            savedSlug={saved.slug}
            onSlug={(slug) => set({ slug })}
            onPublished={(isPublished) => set({ isPublished })}
          />

          <section className="t-panel" aria-labelledby="site-identity">
            <div className="t-panel-h">
              <h2 id="site-identity">{tr('الهوية', undefined, 'brand')}</h2>
            </div>
            <div className="t-panel-b">
              <Field
                label={tr('اسم الموقع')}
                required
                maxLength={80}
                value={form.name}
                onChange={(e) => set({ name: e.target.value })}
              />
              <Field
                label={tr('سطر تعريفي')}
                maxLength={160}
                value={form.tagline}
                onChange={(e) => set({ tagline: e.target.value })}
              />
              <TextArea
                label={tr('نبذة عن الشركة')}
                maxLength={4000}
                rows={5}
                value={form.about}
                onChange={(e) => set({ about: e.target.value })}
              />
              <ImageField
                endpoint={IMAGES}
                label={tr('الشعار')}
                value={form.logoId}
                disabled={!manage}
                onChange={(logoId) => set({ logoId })}
              />
              <ImageField
                endpoint={IMAGES}
                label={tr('صورة الغلاف')}
                value={form.coverId}
                disabled={!manage}
                onChange={(coverId) => set({ coverId })}
              />
              <div className="web-swatches" role="group" aria-label={tr('لون الموقع')}>
                {ACCENTS.map(([color, name]) => (
                  <button
                    key={color}
                    type="button"
                    className="web-swatch"
                    style={{ background: color }}
                    aria-label={tr(name)}
                    aria-pressed={form.accent === color}
                    onClick={() => set({ accent: color })}
                  />
                ))}
                <label className="t-check">
                  <input
                    className="web-color"
                    type="color"
                    value={form.accent}
                    onChange={(e) => set({ accent: e.target.value.toLowerCase() })}
                  />
                  <span>{tr('لون مخصص')}</span>
                </label>
              </div>
            </div>
          </section>

          <section className="t-panel" aria-labelledby="site-services">
            <div className="t-panel-h">
              <h2 id="site-services">{tr('الخدمات')}</h2>
            </div>
            <div className="t-panel-b">
              {services.map((s, i) => (
                <div
                  key={s.key}
                  className="web-card"
                  role="group"
                  aria-label={tr('خدمة {value}', { value: i + 1 })}
                >
                  <Field
                    label={tr('اسم الخدمة')}
                    required
                    maxLength={80}
                    value={s.title}
                    error={s.title.trim() ? null : tr('اكتب اسم الخدمة أو احذفها.')}
                    onChange={(e) => setService(s.key, { title: e.target.value })}
                  />
                  <TextArea
                    label={tr('وصف مختصر')}
                    maxLength={400}
                    rows={2}
                    value={s.text}
                    onChange={(e) => setService(s.key, { text: e.target.value })}
                  />
                  <ImageField
                    endpoint={IMAGES}
                    label={tr('صورة الخدمة')}
                    value={s.imageId}
                    disabled={!manage}
                    onChange={(imageId) => setService(s.key, { imageId })}
                  />
                  <div className="t-row">
                    <button
                      type="button"
                      className="t-btn t-btn-ghost t-btn-sm"
                      aria-label={tr('تقديم الخدمة {value}', { value: i + 1 })}
                      disabled={i === 0}
                      onClick={() => shift(i, -1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="t-btn t-btn-ghost t-btn-sm"
                      aria-label={tr('تأخير الخدمة {value}', { value: i + 1 })}
                      disabled={i === services.length - 1}
                      onClick={() => shift(i, 1)}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className="t-btn t-btn-danger-quiet t-btn-sm t-push"
                      onClick={() => set({ services: services.filter((x) => x.key !== s.key) })}
                    >
                      {tr('حذف الخدمة {value}', { value: i + 1 })}
                    </button>
                  </div>
                </div>
              ))}
              <div>
                <button
                  type="button"
                  className="t-btn t-btn-secondary"
                  disabled={services.length >= MAX_SERVICES}
                  onClick={() =>
                    set({
                      services: [
                        ...services,
                        { key: ++serviceKey, title: '', text: '', imageId: null },
                      ],
                    })
                  }
                >
                  {tr('إضافة خدمة')}
                </button>
              </div>
            </div>
          </section>

          <section className="t-panel" aria-labelledby="site-contact">
            <div className="t-panel-h">
              <h2 id="site-contact">{tr('التواصل')}</h2>
            </div>
            <div className="t-panel-b">
              <div className="t-grid-2">
                <Field
                  label={tr('الهاتف')}
                  type="tel"
                  dir="ltr"
                  maxLength={20}
                  value={form.phone}
                  error={bad.phone}
                  onChange={(e) => set({ phone: e.target.value })}
                />
                <Field
                  label={tr('واتساب')}
                  type="tel"
                  dir="ltr"
                  maxLength={20}
                  hint={tr('اكتب الرقم بمفتاح الدولة مثل ‎+966')}
                  value={form.whatsapp}
                  error={bad.whatsapp}
                  onChange={(e) => set({ whatsapp: e.target.value })}
                />
                <Field
                  label={tr('البريد الإلكتروني')}
                  type="email"
                  dir="ltr"
                  maxLength={254}
                  value={form.email}
                  onChange={(e) => set({ email: e.target.value })}
                />
                <Field
                  label={tr('رابط الموقع على الخريطة')}
                  type="url"
                  dir="ltr"
                  value={form.mapUrl}
                  error={bad.mapUrl}
                  onChange={(e) => set({ mapUrl: e.target.value })}
                />
              </div>
              <Field
                label={tr('العنوان')}
                maxLength={300}
                value={form.address}
                onChange={(e) => set({ address: e.target.value })}
              />
              <TextArea
                label={tr('ساعات العمل')}
                maxLength={300}
                rows={2}
                value={form.hours}
                onChange={(e) => set({ hours: e.target.value })}
              />
              <div className="t-grid-2">
                {SOCIAL.map(([key, label]) => (
                  <Field
                    key={key}
                    label={tr(label)}
                    type="url"
                    dir="ltr"
                    placeholder="https://"
                    value={form.social[key]}
                    error={bad.social[key]}
                    onChange={(e) => set({ social: { ...form.social, [key]: e.target.value } })}
                  />
                ))}
              </div>
            </div>
          </section>

          <section className="t-panel" aria-labelledby="site-options">
            <div className="t-panel-h">
              <h2 id="site-options">{tr('خيارات')}</h2>
            </div>
            <div className="t-panel-b">
              <Check
                label={tr('إظهار السجل التجاري والرقم الضريبي')}
                checked={form.showLegal}
                onChange={(showLegal) => set({ showLegal })}
              />
              <Check
                label={tr('نموذج «تواصل معنا»')}
                checked={form.contactForm}
                onChange={(contactForm) => set({ contactForm })}
              />
            </div>
          </section>
        </fieldset>

        <Messages error={error} notice={dirty ? null : notice} />
        {manage ? (
          <div className="web-bar">
            <button
              type="submit"
              className="t-btn t-btn-primary"
              disabled={busy || !valid || !dirty}
            >
              {tr('حفظ')}
            </button>
            <span role="status" className="t-muted">
              {unsaved
                ? tr('توجد تغييرات غير محفوظة')
                : dirty
                  ? tr('الموقع لم يُحفظ بعد')
                  : tr('لا تغييرات')}
            </span>
          </div>
        ) : null}
      </form>
    </>
  );
}

function Address({
  slug,
  savedSlug,
  error,
  published,
  onSlug,
  onPublished,
}: {
  slug: string;
  savedSlug: string;
  error: string | null;
  published: boolean;
  onSlug: (v: string) => void;
  onPublished: (v: boolean) => void;
}) {
  const [origin, setOrigin] = useState('');
  const [qr, setQr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => setOrigin(window.location.origin), []);
  const url = `${origin}/s/${slug}`;
  // The QR and the open button are for the address that is really saved.
  const live = savedSlug && origin ? `${origin}/s/${savedSlug}` : '';
  useEffect(() => {
    let stop = false;
    setQr(null);
    if (live) {
      QRCode.toDataURL(live, { margin: 1, width: 336 }).then(
        (d) => !stop && setQr(d),
        () => undefined,
      );
    }
    return () => {
      stop = true;
    };
  }, [live]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section className="t-panel" aria-labelledby="site-address">
      <div className="t-panel-h">
        <h2 id="site-address">{tr('عنوان الموقع')}</h2>
      </div>
      <div className="t-panel-b">
        <Field
          label={tr('العنوان (بالإنجليزية)')}
          dir="ltr"
          required
          maxLength={40}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={slug}
          error={error}
          onChange={(e) => {
            setCopied(false);
            onSlug(slugInput(e.target.value));
          }}
        />
        {slug ? (
          <>
            <p className="web-url t-muted">{url}</p>
            <div className="t-row">
              <button type="button" className="t-btn t-btn-secondary" onClick={() => void copy()}>
                {copied ? tr('نُسخ الرابط') : tr('نسخ الرابط')}
              </button>
              {live && savedSlug === slug ? (
                <a
                  className="t-btn t-btn-secondary"
                  href={live}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {tr('فتح الموقع')}
                </a>
              ) : null}
            </div>
          </>
        ) : null}
        <Check label={tr('الموقع منشور للزوار')} checked={published} onChange={onPublished} />
        {qr ? <img className="web-qr" src={qr} alt={tr('رمز QR لعنوان الموقع')} /> : null}
      </div>
    </section>
  );
}
