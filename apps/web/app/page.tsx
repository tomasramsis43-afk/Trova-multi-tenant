import { ThemeToggle } from './theme-toggle';
import styles from './page.module.css';

// Phase B shell. Real screens are built only after the owner approves the
// interactive mockup (floating bottom dock), per docs/DESIGN_SYSTEM.md.
// This page shows one real thing: whether the API answers.

export const dynamic = 'force-dynamic';

async function apiStatus(): Promise<'ok' | 'down' | 'not-configured'> {
  const base = process.env.NEXT_PUBLIC_API_URL;
  if (!base) return 'not-configured';
  try {
    const res = await fetch(`${base}/health/live`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    });
    return res.ok ? 'ok' : 'down';
  } catch {
    return 'down';
  }
}

const LABELS = {
  ok: 'الخادم متصل',
  down: 'الخادم غير متاح الآن',
  'not-configured': 'عنوان الخادم غير مضبوط (NEXT_PUBLIC_API_URL)',
} as const;

export default async function Home() {
  const status = await apiStatus();
  return (
    <main className={styles.main}>
      <section className={styles.card}>
        <h1 className={styles.title}>Trova</h1>
        <p className={styles.subtitle}>
          إعداد المشروع (المرحلة B). الشاشات تُبنى بعد اعتماد النموذج.
        </p>
        <p className={styles.status} data-status={status} role="status">
          {LABELS[status]}
        </p>
        <ThemeToggle />
      </section>
    </main>
  );
}
