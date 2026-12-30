import { describe, expect, it } from 'vitest';
import { INDUSTRY_GROUPS } from '../lib/apps';
import { commandAllowed, parseCommand } from '../lib/commands';
import { journeyOf, type JourneyTab } from '../lib/journey';
import { navGroups, SCREENS, visibleScreens, type Access } from '../lib/nav';
import { HIDDEN_SCREENS, suits, weighs } from '../lib/sector-screens';

const SECTORS = INDUSTRY_GROUPS.flatMap((g) => g.items)
  .map((i) => i.key)
  .filter((k) => k !== 'other');
const MODULES = [...new Set(SCREENS.flatMap((s) => s.module ?? []))];

/** An owner with every permission and, unless said otherwise, every app. */
const access = (sector: string | null, modules: string[] = MODULES): Access => ({
  companyId: 'c1',
  company: {
    legalName: 'Co',
    tradeName: null,
    countryCode: 'SA',
    baseCurrency: 'SAR',
    sector,
  },
  isOwner: true,
  mfaSetupRequired: false,
  permissions: SCREENS.flatMap((s) => s.anyOf ?? []),
  modules,
  subscription: { status: 'active', writable: true, trialEndsAt: null },
  eInvoicing: 'on',
});
const ids = (sector: string | null, modules?: string[]) =>
  visibleScreens(access(sector, modules)).map((s) => s.id);
const without = (module: string) => MODULES.filter((m) => m !== module);

describe('screens of each line of business', () => {
  it('has a row for every line of business, naming screens that exist', () => {
    expect(Object.keys(HIDDEN_SCREENS).sort()).toEqual([...SECTORS].sort());
    const known = new Set(SCREENS.map((s) => s.id));
    expect(
      Object.values(HIDDEN_SCREENS)
        .flat()
        .filter((id) => !known.has(id)),
    ).toEqual([]);
  });

  it('never hides a tab of the road', () => {
    for (const sector of SECTORS) {
      const tabs: JourneyTab[] = [...(journeyOf(sector)?.tabs ?? [])];
      const all = tabs.flatMap((t) => (t.fallback ? [t, t.fallback] : [t]));
      for (const t of all) {
        expect(suits(t.screen, access(sector)), `${sector}: ${t.screen}`).toBe(true);
      }
    }
  });

  it('gives a hospital no sales extras, and labels only with a pharmacy', () => {
    const shown = ids('hospital');
    for (const id of ['sales-orders', 'sales-offers', 'sales-commissions']) {
      expect(shown).not.toContain(id);
    }
    expect(shown).toEqual(expect.arrayContaining(['labels', 'price-lists', 'clinic-inpatient']));
    expect(ids('hospital', without('pharmacy'))).not.toContain('labels');
    expect(navGroups(access('hospital')).find((g) => g.id === 'clinic')?.title).toBe('المستشفى');
  });

  it('keeps each business to its own screens', () => {
    expect(ids('clinic')).not.toContain('clinic-inpatient');
    expect(
      navGroups(access('law'))
        .find((g) => g.id === 'inventory')
        ?.screens.map((s) => s.title),
    ).toEqual(['الأصناف والخدمات']);
    expect(ids('grocery')).not.toContain('sales-orders');
    // Everything but the screens of site work (estimates and letters of guarantee) and of
    // contracts sold to repair customers.
    const site = ['estimates', 'guarantees'];
    const repairs = ['maintenance-contracts'];
    const hospital = ['clinic-blood-bank', 'clinic-sterilization'];
    expect(ids('distribution')).toEqual(
      expect.arrayContaining(
        ids(null).filter((id) => ![...site, ...repairs, ...hospital].includes(id)),
      ),
    );
    for (const id of hospital) {
      expect(ids('hospital')).toContain(id);
      expect(ids('clinic')).not.toContain(id);
      expect(ids('pharmacy')).not.toContain(id);
    }
    for (const id of repairs) expect(ids('restaurant')).not.toContain(id);
    expect(ids('field_service')).toEqual(expect.arrayContaining(repairs));
    for (const id of site) expect(ids('distribution')).not.toContain(id);
    expect(ids('contracting')).toEqual(expect.arrayContaining(site));
  });

  it('hides nothing without a known line of business', () => {
    const all = visibleScreens(access(null)).map((s) => s.title);
    for (const sector of ['other', 'بيع زهور', 'constructor']) {
      expect(visibleScreens(access(sector)).map((s) => s.title)).toEqual(all);
    }
    expect(ids(null)).toEqual(expect.arrayContaining(['sales-offers', 'clinic-inpatient']));
  });

  it('asks about scales only where goods are weighed', () => {
    expect(['grocery', 'other', null].map(weighs)).toEqual([true, true, true]);
    expect(['clothing', 'salon'].map(weighs)).toEqual([false, false]);
  });

  it('refuses a quote command where there are no quotes', () => {
    const quote = parseCommand('عرض سعر لمكتب الوادي')!;
    expect(commandAllowed(quote, access('hospital'))).toBe(false);
    expect(commandAllowed(quote, access('factory'))).toBe(true);
    expect(commandAllowed(parseCommand('فاتورة لمكتب الوادي')!, access('hospital'))).toBe(true);
  });
});

describe('dispensing prescriptions', () => {
  it('needs both the pharmacy and the clinic', () => {
    expect(ids('hospital')).toContain('pharmacy-prescriptions');
    expect(ids('pharmacy')).toContain('pharmacy-prescriptions');
    expect(ids('hospital', without('clinic'))).not.toContain('pharmacy-prescriptions');
    expect(ids('clinic', without('pharmacy'))).not.toContain('pharmacy-prescriptions');
  });
});
