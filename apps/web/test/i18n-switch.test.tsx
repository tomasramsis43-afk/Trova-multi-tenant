import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ path: '/' }));
vi.mock('next/navigation', () => ({ usePathname: () => nav.path }));

import { LanguageSwitch } from '../components/shell/language-switch';
import { activate, nameOf, tr, trx } from '../lib/i18n';
import { LocaleRoot } from '../lib/i18n/locale-root';

const NOTE = 'تغيير اللغة يمسح ما كتبته في النماذج المفتوحة.';
const ENGLISH = 'Changing the language clears what you typed in open forms.';

function mount() {
  render(
    <LocaleRoot>
      <LanguageSwitch />
    </LocaleRoot>,
  );
}

afterEach(() => {
  cleanup();
  activate(null);
  nav.path = '/';
  window.localStorage.clear();
  document.documentElement.removeAttribute('dir');
  document.documentElement.removeAttribute('lang');
  vi.unstubAllEnvs();
});

describe('switching the language', () => {
  it('is not offered, and stored English is ignored, unless switched on', () => {
    window.localStorage.setItem('trova-lang', 'en');
    mount();
    expect(screen.queryByRole('menuitem')).toBeNull();
    expect(document.documentElement.dir).toBe('rtl');
  });

  it('goes to English and back, and remembers it', async () => {
    vi.stubEnv('NEXT_PUBLIC_ENGLISH_UI', '1');
    mount();
    expect(screen.getByText(NOTE)).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'English' }));
    await waitFor(() => expect(screen.getByText(ENGLISH)).toBeTruthy());
    expect(document.documentElement.dir).toBe('ltr');
    expect(window.localStorage.getItem('trova-lang')).toBe('en');

    fireEvent.click(screen.getByRole('menuitem', { name: 'العربية' }));
    await waitFor(() => expect(screen.getByText(NOTE)).toBeTruthy());
    expect(document.documentElement.dir).toBe('rtl');
    expect(window.localStorage.getItem('trova-lang')).toBe('ar');
  });

  it('keeps the public pages in Arabic', () => {
    vi.stubEnv('NEXT_PUBLIC_ENGLISH_UI', '1');
    window.localStorage.setItem('trova-lang', 'en');
    nav.path = '/u/token';
    mount();
    expect(screen.getByText(NOTE)).toBeTruthy();
    expect(document.documentElement.dir).toBe('rtl');
  });

  it('fills variables and markup, and falls back to Arabic', () => {
    activate({ 'مرحبا {name}': 'Hello {name}', 'menu::فتح': 'Open', 'اقرأ {doc}': 'Read {doc}' });
    expect(tr('مرحبا {name}', { name: 'A' })).toBe('Hello A');
    expect(tr('فتح', undefined, 'menu')).toBe('Open');
    expect(tr('غير مترجم')).toBe('غير مترجم');
    expect(nameOf({ nameAr: 'اسم', nameEn: null })).toBe('اسم');
    const { container } = render(<p>{trx('اقرأ {doc}', { doc: <b>this</b> })}</p>);
    expect(container.innerHTML).toBe('<p>Read <b>this</b></p>');
  });
});
