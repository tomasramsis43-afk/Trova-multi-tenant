import { describe, expect, it } from 'vitest';
import { pickInTurn } from '../components/journey/tasks';
import {
  claimedPercent,
  claimTotals,
  claimValue,
  isValueLine,
  lineValue,
  qtyAt,
  valueLine,
} from '../lib/claims';
import { activeTab, journeyOf, setupSteps, type SetupFacts } from '../lib/journey';
import { journeyTabs, visibleScreens, type Access } from '../lib/nav';

const access = (over: Partial<Access> = {}, sector: string | null = 'contracting'): Access => ({
  companyId: 'c1',
  company: { legalName: 'Co', tradeName: null, countryCode: 'SA', baseCurrency: 'SAR', sector },
  isOwner: false,
  mfaSetupRequired: false,
  permissions: [
    'projects.projects.view',
    'projects.finance.view',
    'purchases.invoices.view',
    'accounting.reports.view',
  ],
  modules: ['projects', 'sales', 'purchases', 'accounting'],
  subscription: { status: 'active', writable: true, trialEndsAt: null },
  ...over,
});

const titles = (a: Access) => journeyTabs(a).map((t) => t.title);

describe('the road of an activity', () => {
  it('exists for contracting, shops, wholesale, factories and restaurants only', () => {
    for (const sector of ['factory', 'workshop']) {
      expect(journeyOf(sector)?.steps).toEqual(['company', 'recipe', 'materials']);
    }
    for (const sector of [
      'grocery',
      'clothing',
      'electronics',
      'furniture',
      'hardware',
      'bookstore',
      'wholesale',
    ]) {
      expect(journeyOf(sector)?.steps).toEqual(['company', 'items', 'till']);
    }
    for (const sector of ['restaurant', 'cafe']) {
      expect(journeyOf(sector)?.steps).toEqual(['company', 'menu', 'tables', 'till']);
    }
    expect(journeyOf('distribution')?.steps).toEqual(['company', 'items', 'rep', 'route']);
    expect(journeyOf('real_estate')?.steps).toEqual(['company', 'property', 'lease']);
    expect(journeyOf('contracting')?.steps).toEqual(['company', 'customer', 'project']);
    for (const sector of ['retail', 'bakery', 'toString', null, undefined]) {
      expect(journeyOf(sector)).toBeNull();
    }
  });

  it('has five tabs, and drops what the user may not open', () => {
    expect(titles(access())).toEqual(['اليوم', 'المشاريع', 'المستخلصات', 'المشتريات', 'الماليات']);
    expect(titles(access({ permissions: ['projects.projects.view'] }))).toEqual([
      'اليوم',
      'المشاريع',
    ]);
    expect(titles(access({ modules: ['accounting'] }))).toEqual(['اليوم', 'الماليات']);
    expect(titles(access({ branchOnly: ['projects.finance.view'] }))).not.toContain('المستخلصات');
  });

  it('leaves the screens of other activities as they were', () => {
    const ids = (sector: string | null) => visibleScreens(access({}, sector)).map((s) => s.id);
    expect(ids('contracting')).toEqual(expect.arrayContaining(['claims', 'money']));
    for (const sector of ['retail', null]) {
      expect(ids(sector)).not.toContain('claims');
      expect(ids(sector)).not.toContain('money');
      expect(titles(access({}, sector))).toEqual([]);
    }
  });

  it('marks the tab of the longest matching path', () => {
    const tabs = journeyTabs(access());
    expect(activeTab('/projects/claims', tabs)).toBe('/projects/claims');
    expect(activeTab('/projects/p1', tabs)).toBe('/projects');
    expect(activeTab('/', tabs)).toBe('/');
    expect(activeTab('/sections', tabs)).toBeNull();
  });
});

describe('first steps', () => {
  const journey = journeyOf('contracting')!;
  const facts: SetupFacts = {
    company: { legalName: 'Co', vatNumber: null },
    noVat: false,
    hasCustomer: false,
    hasContract: false,
    hasItem: false,
    hasSale: false,
    hasRecipe: null,
    hasStock: null,
    hasMenu: null,
    hasTables: null,
    hasOrder: null,
    hasPart: null,
    hasProduct: null,
    hasOpenShop: null,
    hasDoctor: null,
    hasPatient: null,
    hasRep: null,
    hasRoute: null,
    hasProperty: null,
    hasLease: null,
    hasRooms: null,
    hasBooking: null,
    hasGroup: null,
    hasStudent: null,
    hasVehicle: null,
    hasDriver: null,
    hasTrip: null,
    hasRental: null,
  };
  const done = (over: Partial<SetupFacts>) =>
    setupSteps(journey, { ...facts, ...over }).map((s) => s.done);

  it('reads each step from the data', () => {
    expect(done({})).toEqual([false, false, false]);
    expect(done({ company: { legalName: 'Co', vatNumber: '3' } })).toEqual([true, false, false]);
    expect(done({ noVat: true, hasCustomer: true })).toEqual([true, true, false]);
    expect(done({ noVat: true, hasCustomer: true, hasContract: true })).toEqual([true, true, true]);
  });

  it('leaves out a step the user can know nothing about', () => {
    expect(setupSteps(journey, { ...facts, company: null }).map((s) => s.id)).toEqual([
      'customer',
      'project',
    ]);
  });
});

describe('a shop', () => {
  const shop = (over: Partial<Access> = {}) =>
    access(
      {
        permissions: [
          'pos.sales.create',
          'inventory.items.view',
          'purchases.invoices.view',
          'accounting.reports.view',
        ],
        modules: ['pos', 'sales', 'inventory', 'purchases', 'accounting'],
        ...over,
      },
      'grocery',
    );

  it('has the till as its second tab', () => {
    expect(titles(shop())).toEqual(['اليوم', 'البيع', 'الأصناف', 'المشتريات', 'الماليات']);
    expect(titles(shop({ modules: ['accounting'] }))).toEqual(['اليوم', 'الماليات']);
    expect(titles(shop({ branchOnly: ['pos.sales.create'] }))).not.toContain('البيع');
  });

  it('asks for items and a first sale', () => {
    const facts: SetupFacts = {
      company: { legalName: 'Co', vatNumber: '3' },
      noVat: false,
      hasCustomer: null,
      hasContract: null,
      hasItem: true,
      hasSale: false,
      hasRecipe: null,
      hasStock: null,
      hasMenu: null,
      hasTables: null,
      hasOrder: null,
      hasPart: null,
      hasProduct: null,
      hasOpenShop: null,
      hasDoctor: null,
      hasPatient: null,
      hasRep: null,
      hasRoute: null,
      hasProperty: null,
      hasLease: null,
      hasRooms: null,
      hasBooking: null,
      hasGroup: null,
      hasStudent: null,
      hasVehicle: null,
      hasDriver: null,
      hasTrip: null,
      hasRental: null,
    };
    expect(setupSteps(journeyOf('grocery')!, facts)).toEqual([
      { id: 'company', done: true },
      { id: 'items', done: true },
      { id: 'till', done: false },
    ]);
  });
});

describe('a factory', () => {
  const factory = (over: Partial<Access> = {}) =>
    access(
      {
        permissions: [
          'sales.invoices.view',
          'manufacturing.orders.view',
          'inventory.stock.view',
          'accounting.reports.view',
        ],
        modules: ['sales', 'manufacturing', 'inventory', 'accounting'],
        ...over,
      },
      'factory',
    );

  it('has orders, production and materials between today and money', () => {
    expect(titles(factory())).toEqual(['اليوم', 'الطلبيات', 'الإنتاج', 'المواد الخام', 'الماليات']);
    const noStock = factory({
      permissions: ['manufacturing.orders.view', 'accounting.reports.view'],
    });
    expect(journeyTabs(noStock).find((t) => t.title === 'المواد الخام')?.href).toBe(
      '/manufacturing/materials',
    );
    expect(activeTab('/manufacturing/orders/x', journeyTabs(factory()))).toBe('/manufacturing');
  });

  it('asks for a product with its recipe, then its materials on hand', () => {
    const facts: SetupFacts = {
      company: { legalName: 'Co', vatNumber: '3' },
      noVat: false,
      hasCustomer: null,
      hasContract: null,
      hasItem: null,
      hasSale: null,
      hasRecipe: true,
      hasStock: false,
      hasMenu: null,
      hasTables: null,
      hasOrder: null,
      hasPart: null,
      hasProduct: null,
      hasOpenShop: null,
      hasDoctor: null,
      hasPatient: null,
      hasRep: null,
      hasRoute: null,
      hasProperty: null,
      hasLease: null,
      hasRooms: null,
      hasBooking: null,
      hasGroup: null,
      hasStudent: null,
      hasVehicle: null,
      hasDriver: null,
      hasTrip: null,
      hasRental: null,
    };
    expect(setupSteps(journeyOf('factory')!, facts)).toEqual([
      { id: 'company', done: true },
      { id: 'recipe', done: true },
      { id: 'materials', done: false },
    ]);
  });
});

describe('percent of work and quantities', () => {
  const line = { id: 'l', description: 'x', qty: '3', unitPrice: '100', claimedQty: '1' };

  it('gives four decimals, and the whole contract at 100%', () => {
    expect(qtyAt('50', line)).toBe('1.5');
    expect(qtyAt('66.6667', line)).toBe('2');
    expect(qtyAt('100', line)).toBe('3');
    expect(qtyAt('100', { qty: '7.1234', claimedQty: '0' })).toBe('7.1234');
    expect(qtyAt('33.3333', { qty: '1', claimedQty: '0' })).toBe('0.3333');
  });

  it('never goes below what was claimed', () => {
    expect(claimedPercent(line)).toBe('33.33');
    for (const percent of ['', '0', '10', '33.33']) expect(qtyAt(percent, line)).toBe('1');
    expect(claimValue(qtyAt('33.33', line), line, 'SAR')).toBe('0');
    // Shown as 100 when rounded, yet the last unit can still be claimed.
    expect(qtyAt('100', { qty: '30000', claimedQty: '29999' })).toBe('30000');
  });

  it('prices a claim as the server does: to date, less what was claimed', () => {
    const l = { ...line, unitPrice: '33.335', claimedQty: '1' };
    expect(claimValue('2', l, 'SAR')).toBe('33.33');
  });

  it('keeps a single amount exact through 100 units', () => {
    for (const value of ['1', '1234.56', '0.01', '99999999.999', '500000']) {
      const stored = valueLine(value);
      expect(isValueLine(stored.qty)).toBe(true);
      expect(lineValue(stored.qty, stored.unitPrice)).toBe(value);
    }
    expect(valueLine('90000')).toEqual({ qty: '100', unitPrice: '900' });
    expect(isValueLine('100.0000')).toBe(true);
    expect(isValueLine('10')).toBe(false);
  });

  it('adds tax on the work and holds retention from it before tax', () => {
    expect(claimTotals(['90000', '130000'], '15', '10', '', 'SAR')).toEqual({
      work: '220000.00',
      tax: '33000.00',
      retention: '22000.00',
      advance: '0.00',
      pays: '231000',
    });
    expect(claimTotals(['100'], '0', null, '40', 'SAR').pays).toBe('60');
  });
});

describe('what is asked of the user', () => {
  it('takes one of each kind in turn, five at most', () => {
    expect(pickInTurn([['a1', 'a2', 'a3', 'a4'], ['b1'], [], ['d1', 'd2']], 5)).toEqual([
      'a1',
      'a2',
      'b1',
      'd1',
      'd2',
    ]);
    expect(pickInTurn([[], []], 5)).toEqual([]);
  });
});

describe('transport and car rental', () => {
  it('gives each its own tabs, with nothing of the other', () => {
    const hrefs = (sector: string) => journeyOf(sector)!.tabs.map((t) => t.href);
    expect(hrefs('transport')).toEqual([
      '/',
      '/fleet',
      '/fleet/vehicles',
      '/fleet/drivers',
      '/money',
    ]);
    expect(hrefs('car_rental')).toEqual(['/', '/fleet/rentals', '/fleet/vehicles', '/money']);
  });
});
