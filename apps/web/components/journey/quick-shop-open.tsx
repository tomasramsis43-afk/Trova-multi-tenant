'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { parseAmount } from '../../lib/pos/amount';
import { useSession } from '../../lib/session';
import { Messages, useAction, useLoad } from '../sales/common';
import { SHOP, type SettingsReply } from '../shop-admin/data';
import { ACCENTS, SITE, SITE_SLUG, slugInput, type Site } from '../site-admin/data';
import { Check, TextArea } from '../site-admin/fields';
import { Field, Loading } from '../ui';
import { ShopLink } from './shop-link';
import { tr } from '../../lib/i18n';

const randomSlug = () => `store-${Math.random().toString(36).slice(2, 8)}`;

/** The site as it is, published; a new one with only a name and an address. */
function siteBody(site: Site | null, name: string, slug: string) {
  // Only the fields the server takes: it refuses anything else it sent with them.
  if (site) {
    const { slug: s, name: n, tagline, about, accent, logoId, coverId, services } = site;
    const { phone, whatsapp, email, address, mapUrl, hours, social, showLegal } = site;
    return {
      slug: s,
      isPublished: true,
      name: n,
      tagline,
      about,
      accent,
      logoId,
      coverId,
      services,
      phone,
      whatsapp,
      email,
      address,
      mapUrl,
      hours,
      social,
      showLegal,
      contactForm: site.contactForm,
    };
  }
  return {
    slug,
    isPublished: true,
    name,
    tagline: null,
    about: null,
    accent: ACCENTS[0]![0],
    logoId: null,
    coverId: null,
    services: [],
    phone: null,
    whatsapp: null,
    email: null,
    address: null,
    mapUrl: null,
    hours: null,
    social: {},
    showLegal: false,
    contactForm: true,
  };
}

/**
 * Delivery and payment, then the doors: publishes the site and opens the shop. Only what is
 * missing is made, so it is safe to try again, and on a shop set up by hand.
 */
export function QuickShopOpen({ onClose }: { onClose: () => void }) {
  const { access } = useSession();
  const found = useLoad(async () => {
    const [site, shop] = await Promise.all([
      api<Site | null>(SITE),
      api<SettingsReply>(`${SHOP}/settings`),
    ]);
    return { site, shop };
  }, access.companyId);
  const [name, setName] = useState(access.company.tradeName || access.company.legalName || '');
  const [slug, setSlug] = useState(randomSlug);
  const [fee, setFee] = useState('');
  const [pickup, setPickup] = useState(false);
  /** Null until touched: what the shop already saved, or cash on delivery for a new one. */
  const [codPick, setCod] = useState<boolean | null>(null);
  const [bankPick, setBank] = useState<boolean | null>(null);
  const [detailsPick, setBankDetails] = useState<string | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  if (opened) {
    return (
      <div className="t-stack">
        <p role="status">{tr('متجرك مفتوح. ابعت الرابط لعملائك.')}</p>
        <ShopLink slug={opened} />
        <button type="button" className="t-btn t-btn-primary" onClick={onClose}>
          {tr('تم')}
        </button>
      </div>
    );
  }
  const data = found.data;
  if (!data) return found.error ? <Messages error={found.error} /> : <Loading />;

  const cod = codPick ?? data.shop.settings?.cod ?? true;
  const bank = bankPick ?? data.shop.settings?.bankTransfer ?? false;
  const bankDetails = detailsPick ?? data.shop.settings?.bankDetails ?? '';
  const needSlug = !data.site;
  const needMethod = !data.shop.methods.some((m) => m.isActive);
  const feeValue = fee.trim() ? parseAmount(fee) : '0';
  const valid =
    (!needSlug || (Boolean(name.trim()) && SITE_SLUG.test(slug))) &&
    feeValue !== null &&
    (cod || bank) &&
    (!bank || Boolean(bankDetails.trim()));

  function save() {
    if (!valid || busy || !data || feeValue === null) return;
    void run(async () => {
      // Read again: an earlier try may have made some of it.
      const site = await api<Site | null>(SITE);
      const saved = await api<Site>(SITE, {
        method: 'PUT',
        body: siteBody(site, name.trim(), slug),
      });
      const shop = await api<SettingsReply>(`${SHOP}/settings`);
      const settings = shop.settings;
      const body = {
        isOpen: settings?.isOpen ?? false,
        warehouseId: settings?.warehouseId ?? shop.warehouses[0]?.id,
        cod,
        bankTransfer: bank,
        bankDetails: bankDetails.trim() || null,
        minOrder: settings?.minOrder ?? null,
        note: settings?.note ?? null,
        priceListId: settings?.priceListId ?? null,
      };
      // A delivery fee needs the settings to exist before the method.
      await api(`${SHOP}/settings`, { method: 'PUT', body });
      if (!shop.methods.some((m) => m.isActive)) {
        await api(`${SHOP}/delivery-methods`, {
          method: 'POST',
          body: pickup
            ? { name: tr('استلام من المحل'), kind: 'pickup' }
            : { name: tr('توصيل'), kind: 'delivery', fee: feeValue, feeIncludesTax: true },
        });
      }
      await api(`${SHOP}/settings`, { method: 'PUT', body: { ...body, isOpen: true } });
      setOpened(saved.slug);
    });
  }

  return (
    <form
      className="t-stack"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <Messages error={error} />
      {needSlug ? (
        <>
          <Field
            label={tr('اسم المتجر')}
            maxLength={80}
            readOnly={busy}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <Field
            label={tr('عنوان الرابط بحروف إنجليزية')}
            dir="ltr"
            maxLength={40}
            readOnly={busy}
            value={slug}
            onChange={(e) => setSlug(slugInput(e.target.value))}
          />
        </>
      ) : null}
      {needMethod ? (
        <>
          <Check
            label={tr('العميل يستلم من المحل، من غير توصيل')}
            checked={pickup}
            onChange={setPickup}
          />
          {pickup ? null : (
            <Field
              label={tr('رسوم التوصيل اللي العميل بيدفعها (فارغة = مجانًا)')}
              inputMode="decimal"
              dir="ltr"
              readOnly={busy}
              value={fee}
              onChange={(e) => setFee(e.target.value)}
            />
          )}
        </>
      ) : null}
      <Check label={tr('الدفع عند الاستلام')} checked={cod} onChange={setCod} />
      <Check label={tr('تحويل بنكي')} checked={bank} onChange={setBank} />
      {bank ? (
        <TextArea
          label={tr('بيانات الحساب البنكي')}
          value={bankDetails}
          onChange={(e) => setBankDetails(e.target.value)}
          maxLength={1000}
        />
      ) : null}
      <div className="t-row">
        <button type="submit" className="t-btn t-btn-primary" disabled={busy || !valid}>
          {tr('افتح المتجر')}
        </button>
        <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
          {tr('إغلاق')}
        </button>
      </div>
    </form>
  );
}
