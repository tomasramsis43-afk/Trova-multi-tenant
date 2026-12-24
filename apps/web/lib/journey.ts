// The short road of one line of business (the owner-approved prototype): five tabs and the first
// steps. Another activity joins by adding its entry here. A company without an entry looks and
// behaves as it always did.
import type { IconName } from '../components/icon';

export interface JourneyTab {
  /** The screen in lib/nav that decides who may see the tab. */
  screen: string;
  title: string;
  href: string;
  icon: IconName;
}

export type SetupStepId = 'company' | 'customer' | 'project';

export interface SectorJourney {
  tabs: readonly JourneyTab[];
  steps: readonly SetupStepId[];
}

const JOURNEYS: Readonly<Record<string, SectorJourney>> = {
  contracting: {
    tabs: [
      { screen: 'home', title: 'اليوم', href: '/', icon: 'home' },
      { screen: 'projects', title: 'المشاريع', href: '/projects', icon: 'board' },
      { screen: 'claims', title: 'المستخلصات', href: '/projects/claims', icon: 'invoice' },
      {
        screen: 'purchase-invoices',
        title: 'المشتريات',
        href: '/purchases/invoices',
        icon: 'purchases',
      },
      { screen: 'money', title: 'الفلوس', href: '/money', icon: 'wallet' },
    ],
    steps: ['company', 'customer', 'project'],
  },
};

export function journeyOf(sector: string | null | undefined): SectorJourney | null {
  return sector && Object.hasOwn(JOURNEYS, sector) ? JOURNEYS[sector]! : null;
}

/** The tab a path belongs to: the longest one that holds it. */
export function activeTab(path: string, tabs: readonly JourneyTab[]): string | null {
  let best: JourneyTab | null = null;
  for (const t of tabs) {
    const hit = t.href === '/' ? path === '/' : path === t.href || path.startsWith(`${t.href}/`);
    if (hit && (!best || t.href.length > best.href.length)) best = t;
  }
  return best?.href ?? null;
}

/** What is known about a new company; null where the user may not know or do it. */
export interface SetupFacts {
  company: { legalName: string; vatNumber: string | null } | null;
  /** The user said the company is not registered for VAT (kept on this device). */
  noVat: boolean;
  hasCustomer: boolean | null;
  hasContract: boolean | null;
}

export interface SetupStep {
  id: SetupStepId;
  done: boolean;
}

export function setupSteps(journey: SectorJourney, facts: SetupFacts): SetupStep[] {
  const done: Record<SetupStepId, boolean | null> = {
    company: facts.company
      ? Boolean(facts.company.legalName.trim() && (facts.company.vatNumber || facts.noVat))
      : null,
    customer: facts.hasCustomer,
    project: facts.hasContract,
  };
  return journey.steps.flatMap((id) => (done[id] === null ? [] : [{ id, done: done[id]! }]));
}
