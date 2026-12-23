'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import './print.css';

/**
 * What the browser prints instead of the screen. It sits directly under <body>, hidden until
 * printing, so both the print button and Ctrl+P print it without the app around it.
 */
export function PrintPortal({ page, children }: { page: string; children: ReactNode }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;
  return createPortal(
    <div className="print-portal" lang="ar" dir="rtl">
      <style>{`@page { ${page} }`}</style>
      {children}
    </div>,
    document.body,
  );
}
