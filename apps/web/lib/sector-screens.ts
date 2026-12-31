// Which screens suit a line of business (Tenant.sector). Hiding is for clarity only, never for
// security: the address still opens and the server checks every call. A company without a known
// line of business, and «other», see everything.
import type { Access } from './nav';

type Ids = readonly string[];

// The building blocks most rows share.
const QUOTES: Ids = ['sales-orders', 'sales-commissions'];
const RETAIL_PRICING: Ids = ['price-lists', 'labels'];
const PROJECT_BASED: Ids = ['sales-offers', 'sales-commissions', ...RETAIL_PRICING];
const NO_STOCK: Ids = [
  'warehouses',
  'stock',
  'adjustments',
  'counts',
  'transfers',
  'storage-locations',
];
const OFFICE: Ids = [...PROJECT_BASED, ...NO_STOCK];
const REPAIRS: Ids = ['sales-offers', 'sales-commissions', 'price-lists'];
const EATERY: Ids = [
  ...QUOTES,
  ...RETAIL_PRICING,
  'manufacturing-quality',
  'manufacturing-schedule',
  'manufacturing-standard-costs',
  'manufacturing-shop-floor',
];
const CARE: Ids = ['sales-orders', 'sales-offers', 'sales-commissions'];
// Screens of a care provider alone.
const PROVIDER: Ids = ['clinic-equipment', 'clinic-quality', 'clinic-immunizations'];

// Screens of a hospital alone.
const HOSPITAL_ONLY: Ids = ['clinic-blood-bank', 'clinic-sterilization'];

/** The screens each line of business does not get; a web test keeps the keys in step. */
export const HIDDEN_SCREENS: Readonly<Record<string, Ids>> = {
  grocery: QUOTES,
  clothing: QUOTES,
  electronics: [],
  furniture: [],
  hardware: [],
  bookstore: ['sales-commissions'],
  ecommerce: CARE,
  restaurant: EATERY,
  cafe: EATERY,
  bakery: ['sales-commissions'],
  hotel: PROJECT_BASED,
  pharmacy: [...QUOTES, ...PROVIDER, 'clinic-emergency', 'clinic-payouts'],
  clinic: [
    ...CARE,
    ...RETAIL_PRICING,
    'clinic-inpatient',
    'clinic-operations',
    'clinic-emergency',
    'clinic-handover',
  ],
  // Price lists and labels come back with the pharmacy app (hiddenFor).
  hospital: [...CARE, ...RETAIL_PRICING],
  optics: [
    'sales-commissions',
    ...PROVIDER,
    'clinic-emergency',
    'clinic-payouts',
    'pharmacy-prescriptions',
  ],
  salon: [
    ...QUOTES,
    ...PROVIDER,
    'price-lists',
    'clinic-emergency',
    'clinic-payouts',
    'pharmacy-prescriptions',
  ],
  gym: [
    'sales-commissions',
    ...RETAIL_PRICING,
    ...PROVIDER,
    'clinic-emergency',
    'clinic-payouts',
    'pharmacy-prescriptions',
  ],
  contracting: PROJECT_BASED,
  engineering: OFFICE,
  real_estate: [...PROJECT_BASED, 'sales-orders'],
  wholesale: [],
  distribution: [],
  factory: [],
  workshop: REPAIRS,
  consulting: OFFICE,
  law: OFFICE,
  agency: OFFICE,
  field_service: REPAIRS,
  nonprofit: ['labels'],
  school: [...PROJECT_BASED, 'sales-orders'],
  training: [...OFFICE, 'sales-orders', 'school-transport'],
  transport: ['sales-offers', 'sales-commissions', ...RETAIL_PRICING, 'fleet-rentals'],
  car_rental: [...OFFICE, 'sales-orders', 'fleet-trips', 'fleet-contracts', 'fleet-drivers'],
};

type Company = Pick<Access, 'modules'> & { company?: { sector?: string | null } };

function hiddenFor(access: Company): Ids {
  const sector = access.company?.sector;
  if (!sector || !Object.hasOwn(HIDDEN_SCREENS, sector)) return [];
  // Estimates of bills of quantities are how site work is priced, and tenders and contracts for
  // it are what banks guarantee.
  const hidden = [
    ...HIDDEN_SCREENS[sector]!,
    ...(buildsSites(sector) ? [] : ['estimates', 'guarantees']),
    // Contracts are sold to customers for their own devices.
    ...(SELLS_REPAIRS.has(sector) ? [] : ['maintenance-contracts']),
    ...(SELLS_INSTALLMENTS.has(sector) ? [] : ['installment-sales']),
    ...(sector === 'hospital' ? [] : HOSPITAL_ONLY),
  ];
  // A hospital with its own pharmacy prices medicines and labels them.
  return sector === 'hospital' && access.modules.includes('pharmacy')
    ? hidden.filter((id) => !RETAIL_PRICING.includes(id))
    : hidden;
}

export const suits = (screenId: string, access: Company): boolean =>
  !hiddenFor(access).includes(screenId);

/** Whether this company builds on sites and gives parts of the work to subcontractors. */
export const buildsSites = (sector: string | null | undefined): boolean =>
  !sector || !Object.hasOwn(HIDDEN_SCREENS, sector) || sector === 'contracting';

const SELLS_REPAIRS = new Set([
  'electronics',
  'workshop',
  'field_service',
  'engineering',
  'contracting',
]);

const SIZED = new Set([
  'clothing',
  'electronics',
  'furniture',
  'hardware',
  'ecommerce',
  'wholesale',
  'distribution',
  'factory',
]);

/** Whether this company's goods come in sizes and colours. */
export const hasSizes = (sector: string | null | undefined): boolean =>
  !sector || !Object.hasOwn(HIDDEN_SCREENS, sector) || SIZED.has(sector);

/** Lines of business whose buyers may pay a sale by instalments. */
const SELLS_INSTALLMENTS = new Set([
  'clothing',
  'electronics',
  'furniture',
  'hardware',
  'ecommerce',
  'wholesale',
  'distribution',
  'factory',
]);

const SCALES = new Set(['grocery', 'bakery', 'restaurant', 'cafe', 'hardware', 'wholesale']);

/** Whether barcodes from a weighing scale make sense at this company's till. */
export const weighs = (sector: string | null | undefined): boolean =>
  !sector || !Object.hasOwn(HIDDEN_SCREENS, sector) || SCALES.has(sector);

interface Names {
  groups?: Readonly<Record<string, { title: string; hint?: string }>>;
  screens?: Readonly<Record<string, string>>;
}

const OFFICE_NAMES: Names = {
  groups: { inventory: { title: 'الأصناف والخدمات', hint: 'ما تبيعه وأسعاره' } },
  screens: { items: 'الأصناف والخدمات' },
};
const KITCHEN_NAMES: Names = {
  groups: { manufacturing: { title: 'المكونات والتحضير', hint: 'مكونات الأصناف وتحضيرها' } },
};

const TRAINING_NAMES: Names = {
  groups: { school: { title: 'التدريب', hint: 'الدورات والمتدربون' } },
  screens: {
    'school-groups': 'الدورات',
    'school-students': 'المتدربون',
    'school-staff': 'المواد والمدربون',
    'school-messages': 'رسائل المتدربين',
    items: 'الأصناف والخدمات',
  },
};

const NAMES: Readonly<Record<string, Names>> = {
  training: TRAINING_NAMES,
  hospital: { groups: { clinic: { title: 'المستشفى' } } },
  engineering: OFFICE_NAMES,
  consulting: OFFICE_NAMES,
  law: OFFICE_NAMES,
  agency: OFFICE_NAMES,
  restaurant: KITCHEN_NAMES,
  cafe: KITCHEN_NAMES,
  bakery: KITCHEN_NAMES,
};

/** What this line of business calls a section or a screen, where the usual name does not fit. */
export const namesFor = (sector: string | null | undefined): Names =>
  (sector && Object.hasOwn(NAMES, sector) && NAMES[sector]) || {};
