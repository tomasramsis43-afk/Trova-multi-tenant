import { CLINIC_REPORTS } from './clinic.js';
import { POS_REPORTS } from './pos.js';
import { RESTAURANT_REPORTS } from './restaurant.js';
import { PHARMACY_REPORTS } from './pharmacy.js';
import { DISTRIBUTION_REPORTS } from './distribution.js';
import { INVENTORY_REPORTS } from './inventory.js';
import type { ReportDef } from './types.js';

/** Every report the server knows. Each line of business keeps its own in its own file. */
export const REPORTS: readonly ReportDef[] = [
  ...CLINIC_REPORTS,
  ...POS_REPORTS,
  ...RESTAURANT_REPORTS,
  ...PHARMACY_REPORTS,
  ...DISTRIBUTION_REPORTS,
  ...INVENTORY_REPORTS,
];
