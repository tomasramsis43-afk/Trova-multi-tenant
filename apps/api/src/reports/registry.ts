import { CLINIC_REPORTS } from './clinic.js';
import { POS_REPORTS } from './pos.js';
import { RESTAURANT_REPORTS } from './restaurant.js';
import { PHARMACY_REPORTS } from './pharmacy.js';
import { DISTRIBUTION_REPORTS } from './distribution.js';
import { INVENTORY_REPORTS } from './inventory.js';
import { REAL_ESTATE_REPORTS } from './realestate.js';
import { HOTEL_REPORTS } from './hotel.js';
import { SCHOOL_REPORTS } from './school.js';
import { FLEET_REPORTS } from './fleet.js';
import { MANUFACTURING_REPORTS } from './manufacturing.js';
import { MAINTENANCE_REPORTS } from './maintenance.js';
import { PROJECTS_REPORTS } from './projects.js';
import { SHOP_REPORTS } from './shop.js';
import { PEOPLE_REPORTS } from './people.js';
import { SALES_REPORTS } from './sales.js';
import { PURCHASES_REPORTS } from './purchases.js';
import { ASSETS_REPORTS } from './assets.js';
import type { ReportDef } from './types.js';

/** Every report the server knows. Each line of business keeps its own in its own file. */
export const REPORTS: readonly ReportDef[] = [
  ...CLINIC_REPORTS,
  ...POS_REPORTS,
  ...RESTAURANT_REPORTS,
  ...PHARMACY_REPORTS,
  ...DISTRIBUTION_REPORTS,
  ...INVENTORY_REPORTS,
  ...REAL_ESTATE_REPORTS,
  ...HOTEL_REPORTS,
  ...SCHOOL_REPORTS,
  ...FLEET_REPORTS,
  ...MANUFACTURING_REPORTS,
  ...MAINTENANCE_REPORTS,
  ...PROJECTS_REPORTS,
  ...SHOP_REPORTS,
  ...PEOPLE_REPORTS,
  ...SALES_REPORTS,
  ...PURCHASES_REPORTS,
  ...ASSETS_REPORTS,
];
