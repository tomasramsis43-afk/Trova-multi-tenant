/**
 * Who may get which unit. The program refuses what this refuses: there is no override except
 * the doctor's emergency release of O negative red cells.
 */
export type Component =
  'whole_blood' | 'packed_red_cells' | 'plasma' | 'platelets' | 'cryoprecipitate';
export type Abo = 'O' | 'A' | 'B' | 'AB';
export interface Group {
  abo: Abo;
  rhPositive: boolean;
}

export const COMPONENTS = [
  'whole_blood',
  'packed_red_cells',
  'plasma',
  'platelets',
  'cryoprecipitate',
] as const;
export const ABOS = ['O', 'A', 'B', 'AB'] as const;

/** Recipient to the donor groups that may be given. */
type Table = Record<Abo, readonly Abo[]>;
const RED_CELLS: Table = { O: ['O'], A: ['A', 'O'], B: ['B', 'O'], AB: ['AB', 'A', 'B', 'O'] };
const WHOLE: Table = { O: ['O'], A: ['A'], B: ['B'], AB: ['AB'] };
/** The reverse of the red cells: the antibodies are in the donor's plasma. */
const PLASMA: Table = { O: ['O', 'A', 'B', 'AB'], A: ['A', 'AB'], B: ['B', 'AB'], AB: ['AB'] };
const PLATELETS: Table = { O: ['O', 'A'], A: ['A', 'AB'], B: ['B', 'AB'], AB: ['AB'] };

const TABLES: Record<Component, Table> = {
  whole_blood: WHOLE,
  packed_red_cells: RED_CELLS,
  plasma: PLASMA,
  platelets: PLATELETS,
  cryoprecipitate: PLASMA,
};

export function compatible(component: Component, unit: Group, patient: Group): boolean {
  if (!TABLES[component][patient.abo].includes(unit.abo)) return false;
  // Red cells carry the antigen: an Rh negative patient gets Rh negative only.
  const redCells = component === 'whole_blood' || component === 'packed_red_cells';
  return !redCells || patient.rhPositive || !unit.rhPositive;
}

/** What may leave the bank before the patient's sample is tested. */
export const emergencyUnit = (component: Component, unit: Group): boolean =>
  component === 'packed_red_cells' && unit.abo === 'O' && !unit.rhPositive;

/** The longest a unit of each kind is kept from collection, in days. */
export const SHELF_DAYS: Record<Component, number> = {
  whole_blood: 35,
  packed_red_cells: 42,
  plasma: 365,
  platelets: 5,
  cryoprecipitate: 365,
};

export const SCREENS = [
  'hivPositive',
  'hbvPositive',
  'hcvPositive',
  'syphilisPositive',
  'malariaPositive',
] as const;
export type Screening = Record<(typeof SCREENS)[number], boolean | null>;

export function screening(unit: Screening): 'pending' | 'negative' | 'positive' {
  if (SCREENS.some((k) => unit[k] === true)) return 'positive';
  return SCREENS.every((k) => unit[k] === false) ? 'negative' : 'pending';
}

export const EXPIRING_DAYS = 7;
export const RESERVE_HOURS = 72;
/** The doctor's emergency release covers issues for this long. */
export const EMERGENCY_HOURS = 24;
/** A unit taken back after this long is discarded, not restocked. */
export const RESTOCK_MINUTES = 30;
/** A transfusion does not begin on a unit that left the bank longer ago than this. */
export const START_WITHIN_MINUTES = 240;
/** Between two donations of one donor. */
export const DONATION_GAP_DAYS = 56;

export const DONOR_QUESTIONS = [
  'feels_well',
  'age_ok',
  'weight_ok',
  'hemoglobin_ok',
  'no_recent_illness',
  'no_risk_exposure',
  'not_pregnant',
] as const;

export const BEDSIDE_CHECKS = [
  'patient_identity',
  'request',
  'unit_number',
  'blood_group',
  'expiry',
] as const;
