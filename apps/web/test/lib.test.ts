import { describe, expect, it } from 'vitest';
import { MODULES } from '../../api/src/billing/modules';
import { errorCode, readCookie } from '../lib/api';
import { daysText, daysUntil, formatAmount, formatDate } from '../lib/format';
import { balanceOf, isValidAmount, sum } from '../lib/ledger';
import {
  can,
  navGroups,
  groupOfPath,
  normalize,
  noticeHref,
  safeNext,
  SCREENS,
  searchScreens,
  visibleScreens,
  type Access,
  type Screen,
} from '../lib/nav';

const access = (over: Partial<Access> = {}): Access => ({
  companyId: 'c1',
  company: { legalName: 'Co', tradeName: null, countryCode: 'SA', baseCurrency: 'SAR' },
  isOwner: false,
  mfaSetupRequired: false,
  permissions: [],
  modules: [],
  subscription: { status: 'trialing', writable: true, trialEndsAt: null },
  ...over,
});

describe('formatAmount', () => {
  it('groups thousands and fixes decimals', () => {
    expect(formatAmount('1234567.5')).toBe('1,234,567.50');
    expect(formatAmount('0')).toBe('0.00');
    expect(formatAmount('-42.1')).toBe('-42.10');
  });
  it('rounds half away from zero without floating point', () => {
    expect(formatAmount('0.005')).toBe('0.01');
    expect(formatAmount('999.995')).toBe('1,000.00');
    expect(formatAmount('-0.004')).toBe('0.00');
    expect(formatAmount('12345678901234567.895')).toBe('12,345,678,901,234,567.90');
  });
  it('leaves text that is not a number alone', () => {
    expect(formatAmount('abc')).toBe('abc');
  });
});

describe('dates', () => {
  it('shows day/month/year', () => {
    expect(formatDate('2026-12-20')).toBe('20/12/2026');
    expect(formatDate(null)).toBe('');
  });
  it('counts whole days left', () => {
    const now = new Date('2026-12-20T10:00:00Z');
    expect(daysUntil('2026-12-23T09:00:00Z', now)).toBe(3);
    expect(daysUntil('2026-12-19T00:00:00Z', now)).toBe(0);
  });
  it('says day counts the Arabic way', () => {
    expect([0, 1, 2, 3, 10, 11, 14].map(daysText)).toEqual([
      'اليوم',
      'يوم واحد',
      'يومان',
      '3 أيام',
      '10 أيام',
      '11 يومًا',
      '14 يومًا',
    ]);
  });
});

describe('api helpers', () => {
  it('reads one cookie', () => {
    expect(readCookie('a=1; trova_csrf=x%3Dy; b=2', 'trova_csrf')).toBe('x=y');
    expect(readCookie('a=1', 'trova_csrf')).toBeNull();
  });
  it('finds the error code in Nest bodies', () => {
    expect(errorCode(401, { code: 'INVALID_CREDENTIALS' }).code).toBe('INVALID_CREDENTIALS');
    expect(errorCode(403, { message: { code: 'PERMISSION_DENIED' } }).code).toBe(
      'PERMISSION_DENIED',
    );
    expect(errorCode(400, { message: ['bad'] }).code).toBe('VALIDATION_FAILED');
    expect(errorCode(502, null).code).toBe('SERVER_ERROR');
  });
});

describe('navigation', () => {
  const screens: Screen[] = [
    { id: 'home', title: 'اليوم', href: '/', group: 'home' },
    {
      id: 'journal',
      title: 'القيود اليومية',
      href: '/accounting/journal',
      group: 'accounting',
      module: 'accounting',
      anyOf: ['accounting.journal.view'],
      keywords: ['قيد'],
    },
    { id: 'security', title: 'الأمان', href: '/account/security', group: 'account' },
  ];

  it('hides screens without the permission or the module', () => {
    expect(visibleScreens(access(), screens).map((s) => s.id)).toEqual(['home', 'security']);
    expect(
      visibleScreens(access({ permissions: ['accounting.journal.view'] }), screens).map(
        (s) => s.id,
      ),
    ).toEqual(['home', 'security']);
    expect(
      visibleScreens(
        access({ permissions: ['accounting.journal.view'], modules: ['accounting'] }),
        screens,
      ).map((s) => s.id),
    ).toEqual(['home', 'journal', 'security']);
  });

  it('shows only menu groups with something to open', () => {
    expect(navGroups(access(), screens).map((g) => g.id)).toEqual(['home']);
    expect(
      navGroups(
        access({ permissions: ['accounting.journal.view'], modules: ['accounting'] }),
        screens,
      ).map((g) => g.id),
    ).toEqual(['home', 'accounting']);
  });

  it('puts projects in their own group, only with the app and the right', () => {
    const who = access({ permissions: ['projects.projects.view'], modules: ['projects'] });
    expect(visibleScreens(who).map((s) => s.id)).toEqual(
      expect.arrayContaining(['projects', 'project-tasks', 'project-time']),
    );
    expect(navGroups(who).map((g) => g.id)).toContain('projects');
    expect(groupOfPath('/projects/123')).toBe('projects');
    for (const off of [
      { ...who, modules: [] },
      { ...who, permissions: [] },
    ]) {
      expect(navGroups(off).map((g) => g.id)).not.toContain('projects');
    }
  });

  it('gives Alt digits to the first ten menu groups only', () => {
    const groups = navGroups(
      access({
        permissions: SCREENS.flatMap((s) => s.anyOf ?? []),
        modules: MODULES.map((m) => m.key),
      }),
    );
    expect(groups.length).toBeGreaterThan(10);
    expect(groups.map((g) => g.digit)).toEqual(
      groups.map((_, i) => (i < 10 ? String((i + 1) % 10) : '')),
    );
  });

  it('matches Arabic spelling variants', () => {
    expect(normalize('إقفال  الفترةِ')).toBe('اقفال الفتره');
    expect(searchScreens('القيود', screens).map((s) => s.id)).toEqual(['journal']);
    expect(searchScreens('قيد يوميه', screens).map((s) => s.id)).toEqual(['journal']);
    expect(searchScreens('', screens)).toHaveLength(3);
  });

  it('marks the group of the current page', () => {
    expect(groupOfPath('/', screens)).toBe('home');
    expect(groupOfPath('/accounting/journal/123', screens)).toBe('accounting');
    expect(groupOfPath('/nowhere', screens)).toBeNull();
  });

  it('only follows same-site paths after sign-in', () => {
    expect(safeNext('/accounting')).toBe('/accounting');
    expect(safeNext('https://evil.example')).toBe('/');
    expect(safeNext('//evil.example')).toBe('/');
    expect(safeNext('/\\evil.example')).toBe('/');
    for (const sneaky of ['/\t/evil.example', '/\n/evil.example', '/x\\y']) {
      expect(safeNext(sneaky)).toBe('/');
    }
    expect(safeNext(null)).toBe('/');
    expect(noticeHref('/approvals/0190a000-0000-7000-8000-000000000001')).toBe('/approvals');
    expect(noticeHref('/approvals/delegations')).toBe('/approvals/delegations');
    expect(noticeHref('//evil.example')).toBe('/');
  });
});

describe('ledger decimals', () => {
  it('sums without float error', () => {
    expect(sum(['0.1', '0.2'])).toBe('0.3');
    expect(sum(['1000000.000001', '0.000009'])).toBe('1000000.00001');
  });

  it('detects unbalanced drafts', () => {
    const lines = [
      { debit: '100.10', credit: '' },
      { debit: '', credit: '100.1' },
    ];
    expect(balanceOf(lines).balanced).toBe(true);
    expect(balanceOf([...lines, { debit: '0.01', credit: '' }]).difference).toBe('0.01');
  });

  it('validates amounts', () => {
    expect(isValidAmount('12.345678')).toBe(true);
    expect(isValidAmount('12.3456789')).toBe(false);
    expect(isValidAmount('-5')).toBe(false);
    expect(isValidAmount('1e3')).toBe(false);
  });
});

describe('accounting screens', () => {
  const base = {
    companyId: 'c1',
    company: { legalName: 'Co', tradeName: null, countryCode: 'SA', baseCurrency: 'SAR' },
    isOwner: false,
    mfaSetupRequired: false,
    permissions: ['accounting.journal.view'],
    modules: ['accounting'],
    subscription: { status: 'active', writable: true, trialEndsAt: null },
  };

  it('shows only what the permissions allow', () => {
    const ids = visibleScreens(base).map((s) => s.id);
    expect(ids).toContain('journal');
    expect(ids).toContain('periods');
    expect(ids).not.toContain('journal-new');
    expect(ids).not.toContain('reports');
    expect(ids).toContain('approvals');
  });

  it('hides accounting when the module is off', () => {
    const ids = visibleScreens({ ...base, modules: [] }).map((s) => s.id);
    expect(ids).not.toContain('journal');
  });

  it('owners hold every permission', () => {
    expect(can({ ...base, isOwner: true, permissions: [] }, 'accounting.journal.post')).toBe(true);
    expect(can(base, 'accounting.journal.post')).toBe(false);
  });
});

describe('settings screens', () => {
  const base = {
    companyId: 'c1',
    company: { legalName: 'Co', tradeName: null, countryCode: 'SA', baseCurrency: 'SAR' },
    isOwner: false,
    mfaSetupRequired: false,
    permissions: ['members.view'],
    modules: [],
    subscription: { status: 'active', writable: true, trialEndsAt: null },
  };

  it('lists members and roles only with their permissions', () => {
    const ids = visibleScreens(base).map((s) => s.id);
    expect(ids).toContain('members');
    expect(ids).not.toContain('roles');
  });
});
