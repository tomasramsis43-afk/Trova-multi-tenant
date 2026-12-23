import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ path: '/' }));
vi.mock('next/navigation', () => ({ usePathname: () => nav.path }));

import { LanguageSwitch } from '../components/shell/language-switch';
import { activate, nameOf, tr, trx } from '../lib/i18n';
import { accountLanguage, forgetPickedLanguage, saveAccountLanguage } from '../lib/i18n/account';
import { LocaleRoot } from '../lib/i18n/locale-root';

const NOTE = 'تغيير اللغة يمسح ما كتبته في النماذج المفتوحة.';
const ENGLISH = 'Changing the language clears what you typed in open forms.';

function mount(userId: string | undefined = 'u1') {
  render(
    <LocaleRoot>
      <LanguageSwitch userId={userId} />
    </LocaleRoot>,
  );
}

const toEnglish = () => screen.getByRole('menuitem', { name: 'English (Beta)' });

afterEach(() => {
  cleanup();
  activate(null);
  nav.path = '/';
  window.localStorage.clear();
  forgetPickedLanguage();
  document.cookie = 'trova_csrf=; max-age=0';
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute('dir');
  document.documentElement.removeAttribute('lang');
  vi.unstubAllEnvs();
});

describe('switching the language', () => {
  it('is offered by default', () => {
    mount();
    expect(toEnglish()).toBeTruthy();
  });

  it('is hidden, and stored English ignored, when switched off', () => {
    vi.stubEnv('NEXT_PUBLIC_ENGLISH_UI', '0');
    window.localStorage.setItem('trova-lang', 'en');
    mount();
    expect(screen.queryByRole('menuitem')).toBeNull();
    expect(document.documentElement.dir).toBe('rtl');
  });

  it('goes to English and back, saved on the device and the account', async () => {
    document.cookie = 'trova_csrf=c1';
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    mount();
    expect(screen.getByText(NOTE)).toBeTruthy();
    fireEvent.click(toEnglish());
    await waitFor(() => expect(screen.getByText(ENGLISH)).toBeTruthy());
    expect(document.documentElement.dir).toBe('ltr');
    expect(window.localStorage.getItem('trova-lang')).toBe('en');
    expect(fetch).toHaveBeenCalledWith(
      '/v1/me/locale',
      expect.objectContaining({ method: 'PUT', body: '{"locale":"en"}' }),
    );

    fireEvent.click(screen.getByRole('menuitem', { name: 'العربية' }));
    await waitFor(() => expect(screen.getByText(NOTE)).toBeTruthy());
    expect(document.documentElement.dir).toBe('rtl');
    expect(window.localStorage.getItem('trova-lang')).toBe('ar');
  });

  it('switches all the same on a server that cannot save it', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 404 })));
    mount();
    fireEvent.click(toEnglish());
    await waitFor(() => expect(screen.getByText(ENGLISH)).toBeTruthy());
    // The account as read from that server has no locale: nothing overrides the device.
    expect(accountLanguage({ id: 'u2' })).toBeNull();
  });

  it('puts the account before the device, and a newer choice before both', () => {
    expect(accountLanguage({ id: 'u1', locale: 'en' })).toBe('en');
    expect(accountLanguage({ id: 'u1', locale: null })).toBeNull();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    saveAccountLanguage('u1', 'ar');
    expect(accountLanguage({ id: 'u1', locale: 'en' })).toBe('ar');
    expect(accountLanguage({ id: 'u2', locale: 'en' })).toBe('en');
  });

  it('is one button on the signed-out pages, and does not call the server', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    render(
      <LocaleRoot>
        <LanguageSwitch />
      </LocaleRoot>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'English (Beta)' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'العربية' })).toBeTruthy());
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps the public pages in Arabic', () => {
    window.localStorage.setItem('trova-lang', 'en');
    nav.path = '/u/token';
    mount();
    expect(screen.queryByRole('menuitem')).toBeNull();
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
