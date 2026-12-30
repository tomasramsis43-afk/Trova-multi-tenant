import { describe, expect, it } from 'vitest';
import { vaccineMessage } from '../components/clinic/vaccine-message';
import { visibleScreens, type Access } from '../lib/nav';

const CARE = ['clinic-equipment', 'clinic-quality', 'clinic-immunizations'];
const access = (sector: string, permissions: string[], branchOnly: string[] = []): Access => ({
  companyId: 'c1',
  company: { legalName: 'Co', tradeName: null, countryCode: 'SA', baseCurrency: 'SAR', sector },
  isOwner: false,
  mfaSetupRequired: false,
  permissions,
  branchOnly,
  modules: ['clinic'],
  subscription: { status: 'active', writable: true, trialEndsAt: null },
  eInvoicing: 'on',
});
const shown = (a: Access) =>
  visibleScreens(a)
    .map((s) => s.id)
    .filter((id) => CARE.includes(id));
const nurse = ['clinic.records.view', 'clinic.nursing.write'];

describe('equipment, quality and immunization screens', () => {
  it('are a hospital’s and a clinic’s, not other businesses’', () => {
    expect(shown(access('hospital', nurse))).toEqual(CARE);
    expect(shown(access('clinic', nurse))).toEqual(CARE);
    for (const sector of ['optics', 'salon', 'pharmacy', 'gym']) {
      expect(shown(access(sector, nurse))).toEqual([]);
    }
  });

  it('stay closed to a right that only reads, and to a branch role', () => {
    expect(shown(access('hospital', ['clinic.records.view']))).toEqual(['clinic-immunizations']);
    expect(shown(access('hospital', nurse, nurse))).toEqual([]);
  });

  it('writes the family a message naming every dose due', () => {
    const text = vaccineMessage('عيادتي', {
      patientId: 'p',
      name: 'سارة',
      fileNo: 'P-1',
      phone: null,
      doses: [{ vaccine: 'أ', doseNo: 2, dueDate: '2026-01-01', state: 'due' }],
    });
    expect(text).toContain('سارة: أ (الجرعة 2)');
  });
});
