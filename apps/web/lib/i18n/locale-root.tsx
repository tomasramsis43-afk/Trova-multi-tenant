'use client';

import { usePathname } from 'next/navigation';
import {
  createContext,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from 'react';
import { activate, arabicOnly, englishUi, LANG_KEY, type Lang } from './index';

const LocaleContext = createContext<{ lang: Lang; setLang: (lang: Lang) => void }>({
  lang: 'ar',
  setLang: () => undefined,
});

export const useLocale = () => useContext(LocaleContext);

function stored(): Lang {
  if (!englishUi()) return 'ar';
  try {
    return localStorage.getItem(LANG_KEY) === 'en' ? 'en' : 'ar';
  } catch {
    return 'ar';
  }
}

function remember(lang: Lang): void {
  try {
    localStorage.setItem(LANG_KEY, lang);
  } catch {
    /* storage blocked: the choice lasts for this page only */
  }
}

function markDocument(lang: Lang): void {
  const d = document.documentElement;
  d.lang = lang;
  d.dir = lang === 'en' ? 'ltr' : 'rtl';
}

/**
 * The server and the first paint are always Arabic, so hydration matches. When English is
 * chosen the dictionary is loaded and everything below is remounted in it.
 */
export function LocaleRoot({ children }: { children: ReactNode }) {
  const path = usePathname() ?? '/';
  const [choice, setChoice] = useState<Lang>('ar');
  const [lang, setShown] = useState<Lang>('ar');
  const wanted: Lang = arabicOnly(path) ? 'ar' : choice;

  useEffect(() => setChoice(stored()), []);

  useEffect(() => {
    let stop = false;
    if (wanted === 'ar') {
      activate(null);
      setShown('ar');
      // Not while a stored English choice is still being read, on the first pass.
      if (arabicOnly(path) || stored() === 'ar') markDocument('ar');
      return;
    }
    import('./en')
      .then((m) => {
        if (stop) return;
        // Too slow: the page is already on screen in Arabic, and remounting would drop
        // what was typed since. It stays Arabic for this visit.
        if (document.documentElement.dataset.i18nLate) return setChoice('ar');
        activate(m.default);
        markDocument('en');
        setShown('en');
      })
      .catch(() => {
        if (stop) return;
        // Arabic for this visit; the stored choice is kept for the next one.
        markDocument('ar');
        delete document.documentElement.dataset.i18n;
        setChoice('ar');
      });
    return () => {
      stop = true;
    };
  }, [wanted, path]);

  // The page is shown again only once the English tree is in place.
  useLayoutEffect(() => {
    if (lang === 'en') delete document.documentElement.dataset.i18n;
  }, [lang]);

  const setLang = useCallback((next: Lang) => {
    delete document.documentElement.dataset.i18nLate;
    remember(next);
    setChoice(next);
  }, []);

  return (
    <LocaleContext.Provider value={{ lang, setLang }}>
      <Fragment key={lang}>{children}</Fragment>
    </LocaleContext.Provider>
  );
}
