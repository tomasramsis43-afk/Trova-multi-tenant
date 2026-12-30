import { describe, expect, it } from 'vitest';
import {
  compatible,
  emergencyUnit,
  screening,
  SHELF_DAYS,
  type Abo,
  type Component,
} from '../src/clinic/blood-rules.js';

const ABOS: Abo[] = ['O', 'A', 'B', 'AB'];
/** The donor groups each recipient may get, all Rh positive. */
const given = (component: Component) =>
  Object.fromEntries(
    ABOS.map((patient) => [
      patient,
      ABOS.filter((abo) =>
        compatible(component, { abo, rhPositive: true }, { abo: patient, rhPositive: true }),
      ).join(' '),
    ]),
  );

describe('blood compatibility', () => {
  it('follows the antigens for red cells and the antibodies for plasma', () => {
    expect(given('packed_red_cells')).toEqual({ O: 'O', A: 'O A', B: 'O B', AB: 'O A B AB' });
    expect(given('whole_blood')).toEqual({ O: 'O', A: 'A', B: 'B', AB: 'AB' });
    for (const c of ['plasma', 'cryoprecipitate'] as const) {
      expect(given(c)).toEqual({ O: 'O A B AB', A: 'A AB', B: 'B AB', AB: 'AB' });
    }
    expect(given('platelets')).toEqual({ O: 'O A', A: 'A AB', B: 'B AB', AB: 'AB' });
  });

  it('keeps platelets five days', () => {
    expect(SHELF_DAYS.platelets).toBe(5);
  });

  it('gives an Rh negative patient only Rh negative red cells', () => {
    const neg = { abo: 'A', rhPositive: false } as const;
    const pos = { abo: 'A', rhPositive: true } as const;
    for (const c of ['packed_red_cells', 'whole_blood'] as const) {
      expect(compatible(c, pos, neg)).toBe(false);
      expect(compatible(c, neg, pos)).toBe(true);
    }
    expect(compatible('plasma', pos, neg)).toBe(true);
  });

  it('releases only O negative red cells in an emergency', () => {
    expect(emergencyUnit('packed_red_cells', { abo: 'O', rhPositive: false })).toBe(true);
    expect(emergencyUnit('packed_red_cells', { abo: 'O', rhPositive: true })).toBe(false);
    expect(emergencyUnit('whole_blood', { abo: 'O', rhPositive: false })).toBe(false);
    expect(emergencyUnit('plasma', { abo: 'O', rhPositive: false })).toBe(false);
  });

  it('counts a unit screened only when all five are recorded', () => {
    const clean = {
      hivPositive: false,
      hbvPositive: false,
      hcvPositive: false,
      syphilisPositive: false,
      malariaPositive: false,
    };
    expect(screening(clean)).toBe('negative');
    expect(screening({ ...clean, malariaPositive: null })).toBe('pending');
    expect(screening({ ...clean, hivPositive: null, hbvPositive: true })).toBe('positive');
  });
});
