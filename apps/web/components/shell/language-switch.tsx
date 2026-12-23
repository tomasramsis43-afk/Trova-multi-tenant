'use client';

import { englishUi, tr } from '../../lib/i18n';
import { useLocale } from '../../lib/i18n/locale-root';
import { Icon } from '../icon';

/** Each language is named in itself. Offered only where English is switched on. */
export function LanguageSwitch() {
  const { lang, setLang } = useLocale();
  if (!englishUi()) return null;
  const other = lang === 'en' ? 'ar' : 'en';
  return (
    <>
      <button type="button" role="menuitem" className="t-menu-item" onClick={() => setLang(other)}>
        <Icon name="globe" size={16} />
        <span lang={other}>
          {other === 'ar' ? 'العربية' /* i18n-ignore: its own name */ : 'English'}
        </span>
      </button>
      <span className="t-menu-label" style={{ whiteSpace: 'normal', maxWidth: 260 }}>
        {tr('تغيير اللغة يمسح ما كتبته في النماذج المفتوحة.')}
      </span>
    </>
  );
}
