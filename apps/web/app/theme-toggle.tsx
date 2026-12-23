'use client';

import { useEffect, useState } from 'react';
import { Icon } from '../components/icon';
import { tr } from '../lib/i18n';

/** Light and dark, remembered on this device (owner's decision, docs/DESIGN_SYSTEM.md). */
export function useTheme() {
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

  return { dark, toggle };
}

export function ThemeToggle() {
  const { dark, toggle } = useTheme();
  const label = dark ? tr('التبديل إلى الوضع الفاتح') : tr('التبديل إلى الوضع الداكن');
  return (
    <button
      type="button"
      onClick={toggle}
      className="t-btn t-btn-secondary t-btn-icon"
      aria-label={label}
      title={label}
    >
      <Icon name={dark ? 'sun' : 'moon'} />
    </button>
  );
}

/** Compact or comfortable table rows, remembered on this device (PLAN.md section 2.4). */
export function useDensity() {
  const [compact, setCompact] = useState(false);

  useEffect(() => {
    setCompact(document.documentElement.dataset.density === 'compact');
  }, []);

  function toggle() {
    const next = !compact;
    setCompact(next);
    if (next) document.documentElement.dataset.density = 'compact';
    else delete document.documentElement.dataset.density;
    try {
      localStorage.setItem('trova-density', next ? 'compact' : 'comfortable');
    } catch {
      /* storage blocked: the choice lasts for this page only */
    }
  }

  return { compact, toggle };
}
