'use client';

import { useEffect, useState } from 'react';

export function ThemeToggle() {
  const [dark, setDark] = useState(false);

  useEffect(() => {
    setDark(document.documentElement.dataset.theme === 'dark');
  }, []);

  function toggle() {
    const next = !dark;
    setDark(next);
    if (next) document.documentElement.dataset.theme = 'dark';
    else delete document.documentElement.dataset.theme;
    try {
      localStorage.setItem('trova-theme', next ? 'dark' : 'light');
    } catch {
      /* storage blocked: the choice lasts for this page only */
    }
  }

  return (
    <button type="button" onClick={toggle} aria-pressed={dark} className="toggle">
      {dark ? 'الوضع الفاتح' : 'الوضع الداكن'}
    </button>
  );
}
