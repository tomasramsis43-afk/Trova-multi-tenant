'use client';

import { useEffect, useState } from 'react';
import { Icon } from '../components/icon';

/** Light and dark, remembered on this device (owner's decision, docs/DESIGN_SYSTEM.md). */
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

  const label = dark ? 'التبديل إلى الوضع الفاتح' : 'التبديل إلى الوضع الداكن';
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
export function DensityToggle() {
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

  const label = compact ? 'جداول مريحة' : 'جداول مضغوطة';
  return (
    <button
      type="button"
      onClick={toggle}
      className="t-btn t-btn-secondary t-btn-icon"
      aria-pressed={compact}
      aria-label="جداول مضغوطة"
      title={label}
    >
      <Icon name="board" />
    </button>
  );
}
