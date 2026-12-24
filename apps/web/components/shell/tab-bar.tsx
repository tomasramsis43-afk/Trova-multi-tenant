'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { activeTab } from '../../lib/journey';
import { journeyTabs } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { Icon } from '../icon';
import { tr } from '../../lib/i18n';

/** The five tabs at the bottom of a phone, for a company with a road of its own. */
export function TabBar() {
  const { access } = useSession();
  const tabs = journeyTabs(access);
  const current = activeTab(usePathname(), tabs);
  return (
    <nav className="t-tabbar" aria-label={tr('الأقسام الأساسية')} data-tour="tabs">
      {tabs.map((t) => (
        <Link key={t.href} href={t.href} aria-current={current === t.href ? 'page' : undefined}>
          <Icon name={t.icon} size={20} />
          <span>{tr(t.title)}</span>
        </Link>
      ))}
    </nav>
  );
}
