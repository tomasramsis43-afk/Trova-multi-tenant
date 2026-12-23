'use client';

import { usePathname } from 'next/navigation';
import { arabicOnly, englishUi, tr } from '../../lib/i18n';
import { saveAccountLanguage } from '../../lib/i18n/account';
import { useLocale } from '../../lib/i18n/locale-root';
import { Icon } from '../icon';

/**
 * Each language is named in itself. With userId the choice is also saved on the account;
 * without it (the signed-out pages) it is a single button and stays on the device.
 */
export function LanguageSwitch({ userId }: { userId?: string }) {
  const { lang, setLang } = useLocale();
  const path = usePathname() ?? '/';
  if (!englishUi() || arabicOnly(path)) return null;
  const other = lang === 'en' ? 'ar' : 'en';
  const name = (
    <span lang={other}>
      {other === 'ar' ? 'العربية' /* i18n-ignore: its own name */ : 'English (Beta)'}
    </span>
  );
  const pick = () => {
    if (userId) saveAccountLanguage(userId, other);
    setLang(other);
  };
  const warning = tr('تغيير اللغة يمسح ما كتبته في النماذج المفتوحة.');
  if (!userId) {
    return (
      <button type="button" className="t-btn t-btn-ghost t-btn-sm" title={warning} onClick={pick}>
        <Icon name="globe" size={16} />
        {name}
      </button>
    );
  }
  return (
    <>
      <button type="button" role="menuitem" className="t-menu-item" onClick={pick}>
        <Icon name="globe" size={16} />
        {name}
      </button>
      <span className="t-menu-label" style={{ whiteSpace: 'normal', maxWidth: 260 }}>
        {warning}
      </span>
    </>
  );
}
