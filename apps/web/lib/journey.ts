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
  /** Shown in this place when the user may not open the tab. */
  fallback?: JourneyTab;
}

export type SetupStepId =
  | 'company'
  | 'customer'
  | 'project'
  | 'items'
  | 'till'
  | 'recipe'
  | 'materials'
  | 'menu'
  | 'tables'
  | 'device'
  | 'parts'
  | 'webProducts'
  | 'delivery'
  | 'doctor'
  | 'patient'
  | 'rep'
  | 'route'
  | 'property'
  | 'lease'
  | 'rooms'
  | 'group'
  | 'student'
  | 'booking'
  | 'vehicle'
  | 'driver'
  | 'trip'
  | 'rental';

export interface SectorJourney {
  /** What the business is about: decides the job, the tasks of the day and the profit screen. */
  kind:
    | 'projects'
    | 'retail'
    | 'factory'
    | 'restaurant'
    | 'service'
    | 'online'
    | 'clinic'
    | 'distribution'
    | 'property'
    | 'lodging'
    | 'education'
    | 'transport'
    | 'rental';
  /** A training center says courses and trainees where a school says classes and students. */
  training?: boolean;
  tabs: readonly JourneyTab[];
  steps: readonly SetupStepId[];
}

/** Shops and wholesale: sell at the till, keep items, buy, and see what earns. */
const RETAIL: SectorJourney = {
  kind: 'retail',
  tabs: [
    { screen: 'home', title: 'اليوم', href: '/', icon: 'home' },
    {
      screen: 'cashier',
      title: 'البيع',
      href: '/pos',
      icon: 'till',
      // Without a till (a company from before, a branch role): sales invoices.
      fallback: {
        screen: 'sales-invoices',
        title: 'البيع',
        href: '/sales/invoices',
        icon: 'invoice',
      },
    },
    { screen: 'items', title: 'الأصناف', href: '/inventory/items', icon: 'inventory' },
    {
      screen: 'purchase-invoices',
      title: 'المشتريات',
      href: '/purchases/invoices',
      icon: 'purchases',
    },
    { screen: 'money', title: 'الماليات', href: '/money', icon: 'wallet' },
  ],
  steps: ['company', 'items', 'till'],
};

/** Factories and workshops: take orders, make from a recipe, and see what each product earns. */
const FACTORY: SectorJourney = {
  kind: 'factory',
  tabs: [
    { screen: 'home', title: 'اليوم', href: '/', icon: 'home' },
    { screen: 'sales-orders', title: 'الطلبيات', href: '/sales/orders', icon: 'invoice' },
    { screen: 'manufacturing-orders', title: 'الإنتاج', href: '/manufacturing', icon: 'board' },
    {
      screen: 'stock',
      title: 'المواد الخام',
      href: '/inventory/stock',
      icon: 'inventory',
      // Without the right to balances: what the planned orders need.
      fallback: {
        screen: 'manufacturing-materials',
        title: 'المواد الخام',
        href: '/manufacturing/materials',
        icon: 'inventory',
      },
    },
    { screen: 'money', title: 'الماليات', href: '/money', icon: 'wallet' },
  ],
  steps: ['company', 'recipe', 'materials'],
};

/** Restaurants and cafés: a menu and tables, orders to the kitchen, and the bill at the till. */
const RESTAURANT: SectorJourney = {
  kind: 'restaurant',
  tabs: [
    { screen: 'home', title: 'اليوم', href: '/', icon: 'home' },
    { screen: 'restaurant', title: 'الطاولات', href: '/restaurant', icon: 'board' },
    { screen: 'kitchen', title: 'المطبخ', href: '/kitchen', icon: 'meal' },
    {
      screen: 'restaurant-menu',
      title: 'قائمة الطعام',
      href: '/restaurant/menu',
      icon: 'inventory',
      // A cashier has no menu to keep: the till takes its place.
      fallback: { screen: 'cashier', title: 'البيع', href: '/pos', icon: 'till' },
    },
    { screen: 'money', title: 'الماليات', href: '/money', icon: 'wallet' },
  ],
  steps: ['company', 'menu', 'tables', 'till'],
};

/** Repair and service shops: take a device in, repair it, hand it over with an invoice. */
const SERVICE: SectorJourney = {
  kind: 'service',
  tabs: [
    { screen: 'home', title: 'اليوم', href: '/', icon: 'home' },
    { screen: 'maintenance-orders', title: 'الأوامر', href: '/maintenance', icon: 'board' },
    {
      screen: 'maintenance-equipment',
      title: 'الأجهزة',
      href: '/maintenance/equipment',
      icon: 'wrench',
    },
    { screen: 'items', title: 'قطع الغيار', href: '/inventory/items', icon: 'inventory' },
    { screen: 'money', title: 'الماليات', href: '/money', icon: 'wallet' },
  ],
  steps: ['company', 'device', 'parts'],
};

/** Online shops: show products, take orders, prepare them and collect. */
const ONLINE: SectorJourney = {
  kind: 'online',
  tabs: [
    { screen: 'home', title: 'اليوم', href: '/', icon: 'home' },
    { screen: 'shop-orders', title: 'الطلبات', href: '/shop', icon: 'invoice' },
    { screen: 'shop-products', title: 'المنتجات', href: '/shop/products', icon: 'inventory' },
    { screen: 'shop-settings', title: 'المتجر', href: '/shop/settings', icon: 'shop' },
    { screen: 'money', title: 'الماليات', href: '/money', icon: 'wallet' },
  ],
  steps: ['company', 'webProducts', 'delivery'],
};

/** Clinics and hospitals: book, see the patient, and keep the file. */
const CLINIC: SectorJourney = {
  kind: 'clinic',
  tabs: [
    { screen: 'home', title: 'اليوم', href: '/', icon: 'home' },
    { screen: 'clinic-appointments', title: 'المواعيد', href: '/clinic', icon: 'board' },
    { screen: 'clinic-patients', title: 'المرضى', href: '/clinic/patients', icon: 'contacts' },
    { screen: 'clinic-doctors', title: 'الأطباء', href: '/clinic/doctors', icon: 'clinic' },
    { screen: 'money', title: 'الماليات', href: '/money', icon: 'wallet' },
  ],
  steps: ['company', 'doctor', 'patient'],
};

/** Distribution companies: reps go out on routes from their vans. */
const DISTRIBUTION: SectorJourney = {
  kind: 'distribution',
  tabs: [
    { screen: 'home', title: 'اليوم', href: '/', icon: 'home' },
    { screen: 'distribution-day', title: 'الزيارات', href: '/distribution', icon: 'board' },
    {
      screen: 'distribution-routes',
      title: 'خطوط السير',
      href: '/distribution/routes',
      icon: 'contacts',
      // A rep keeps no routes: their items instead.
      fallback: { screen: 'items', title: 'الأصناف', href: '/inventory/items', icon: 'inventory' },
    },
    { screen: 'distribution-reps', title: 'المناديب', href: '/distribution/reps', icon: 'truck' },
    { screen: 'money', title: 'الماليات', href: '/money', icon: 'wallet' },
  ],
  steps: ['company', 'items', 'rep', 'route'],
};

/** Real estate: properties and their units, contracts, and collecting what is due. */
/** Schools: classes, students, what is owed in fees, and who came today. */
const SCHOOL: SectorJourney = {
  kind: 'education',
  tabs: [
    { screen: 'home', title: 'اليوم', href: '/', icon: 'home' },
    { screen: 'school-groups', title: 'الفصول', href: '/school', icon: 'board' },
    { screen: 'school-students', title: 'الطلاب', href: '/school/students', icon: 'contacts' },
    { screen: 'school-due', title: 'التحصيل', href: '/school/due', icon: 'till' },
    { screen: 'money', title: 'الماليات', href: '/money', icon: 'wallet' },
  ],
  steps: ['company', 'group', 'student'],
};

/** Training centers: the same day, in courses and trainees. */
const TRAINING: SectorJourney = {
  ...SCHOOL,
  training: true,
  tabs: SCHOOL.tabs.map((t) =>
    t.screen === 'school-groups'
      ? { ...t, title: 'الدورات' }
      : t.screen === 'school-students'
        ? { ...t, title: 'المتدربون' }
        : t,
  ),
};

const PROPERTY: SectorJourney = {
  kind: 'property',
  tabs: [
    { screen: 'home', title: 'اليوم', href: '/', icon: 'home' },
    { screen: 'realestate-properties', title: 'العقارات', href: '/realestate', icon: 'board' },
    { screen: 'realestate-leases', title: 'العقود', href: '/realestate/leases', icon: 'invoice' },
    { screen: 'realestate-due', title: 'التحصيل', href: '/realestate/due', icon: 'till' },
    { screen: 'money', title: 'الماليات', href: '/money', icon: 'wallet' },
  ],
  steps: ['company', 'property', 'lease'],
};

/** Hotels and furnished apartments: rooms, who is coming and leaving, and the money. */
const LODGING: SectorJourney = {
  kind: 'lodging',
  tabs: [
    { screen: 'home', title: 'اليوم', href: '/', icon: 'home' },
    { screen: 'hotel-board', title: 'الغرف', href: '/hotel', icon: 'board' },
    {
      screen: 'hotel-reservations',
      title: 'الحجوزات',
      href: '/hotel/reservations',
      icon: 'invoice',
    },
    { screen: 'money', title: 'الماليات', href: '/money', icon: 'wallet' },
  ],
  steps: ['company', 'rooms', 'booking'],
};

/** Transport: trips, the cars that make them and who drives. */
const TRANSPORT: SectorJourney = {
  kind: 'transport',
  tabs: [
    { screen: 'home', title: 'اليوم', href: '/', icon: 'home' },
    { screen: 'fleet-trips', title: 'الرحلات', href: '/fleet', icon: 'board' },
    { screen: 'fleet-vehicles', title: 'السيارات', href: '/fleet/vehicles', icon: 'truck' },
    { screen: 'fleet-drivers', title: 'السائقون', href: '/fleet/drivers', icon: 'contacts' },
    { screen: 'money', title: 'الماليات', href: '/money', icon: 'wallet' },
  ],
  steps: ['company', 'vehicle', 'driver', 'trip'],
};

/** Car rental: who books, which car is out, and the money. */
const RENTAL: SectorJourney = {
  kind: 'rental',
  tabs: [
    { screen: 'home', title: 'اليوم', href: '/', icon: 'home' },
    { screen: 'fleet-rentals', title: 'التأجير', href: '/fleet/rentals', icon: 'invoice' },
    { screen: 'fleet-vehicles', title: 'السيارات', href: '/fleet/vehicles', icon: 'truck' },
    { screen: 'money', title: 'الماليات', href: '/money', icon: 'wallet' },
  ],
  steps: ['company', 'vehicle', 'rental'],
};

/** Pharmacies: a shop whose shelf is medicines, with batches that expire. */
const PHARMACY: SectorJourney = {
  ...RETAIL,
  tabs: RETAIL.tabs.map((t) =>
    t.screen === 'items'
      ? {
          screen: 'pharmacy-drugs',
          title: 'الأدوية',
          href: '/pharmacy',
          icon: 'clinic' as const,
          fallback: t,
        }
      : t,
  ),
};

const JOURNEYS: Readonly<Record<string, SectorJourney>> = {
  grocery: RETAIL,
  clothing: RETAIL,
  electronics: RETAIL,
  furniture: RETAIL,
  hardware: RETAIL,
  bookstore: RETAIL,
  wholesale: RETAIL,
  pharmacy: PHARMACY,
  restaurant: RESTAURANT,
  cafe: RESTAURANT,
  factory: FACTORY,
  workshop: FACTORY,
  field_service: SERVICE,
  ecommerce: ONLINE,
  clinic: CLINIC,
  hospital: CLINIC,
  distribution: DISTRIBUTION,
  school: SCHOOL,
  training: TRAINING,
  real_estate: PROPERTY,
  hotel: LODGING,
  transport: TRANSPORT,
  car_rental: RENTAL,
  contracting: {
    kind: 'projects',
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
      { screen: 'money', title: 'الماليات', href: '/money', icon: 'wallet' },
    ],
    steps: ['company', 'customer', 'project'],
  },
};

export function journeyOf(sector: string | null | undefined): SectorJourney | null {
  return sector && Object.hasOwn(JOURNEYS, sector) ? JOURNEYS[sector]! : null;
}

/** A shop or a repair centre types the price its customer pays: tax inside. */
export function pricesWithTax(sector: string | null | undefined): boolean {
  const kind = journeyOf(sector)?.kind;
  return kind === 'retail' || kind === 'online' || kind === 'service';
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
  /** An item the till can sell: priced and with a tax code. */
  hasItem: boolean | null;
  hasSale: boolean | null;
  /** Factory: a product with its recipe, and something in the warehouse to make it from. */
  hasRecipe: boolean | null;
  hasStock: boolean | null;
  /** Restaurant: something on the menu, and a table to sit at. */
  hasMenu: boolean | null;
  hasTables: boolean | null;
  /** Repairs: a device taken in, and spare parts on the shelf. */
  hasOrder: boolean | null;
  hasPart: boolean | null;
  /** Online shop: a published product, and the doors open to buyers. */
  hasProduct: boolean | null;
  hasOpenShop: boolean | null;
  /** Clinic: a doctor to book with, and a patient file. */
  hasDoctor: boolean | null;
  hasPatient: boolean | null;
  /** Distribution: someone to send out, and a round for them. */
  hasRep: boolean | null;
  hasRoute: boolean | null;
  /** Real estate: a unit to offer, and someone in it or who bought one. */
  hasProperty: boolean | null;
  hasLease: boolean | null;
  /** Hotel: rooms to sell, and someone who booked one. */
  hasRooms: boolean | null;
  hasBooking: boolean | null;
  /** School: a class to study in, and someone enrolled in it. */
  hasGroup: boolean | null;
  hasStudent: boolean | null;
  /** Fleet: a car, someone to drive it, and its first trip or booking. */
  hasVehicle: boolean | null;
  hasDriver: boolean | null;
  hasTrip: boolean | null;
  hasRental: boolean | null;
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
    items: facts.hasItem,
    till: facts.hasSale,
    recipe: facts.hasRecipe,
    materials: facts.hasStock,
    menu: facts.hasMenu,
    tables: facts.hasTables,
    device: facts.hasOrder,
    parts: facts.hasPart,
    webProducts: facts.hasProduct,
    delivery: facts.hasOpenShop,
    doctor: facts.hasDoctor,
    patient: facts.hasPatient,
    rep: facts.hasRep,
    route: facts.hasRoute,
    property: facts.hasProperty,
    lease: facts.hasLease,
    rooms: facts.hasRooms,
    booking: facts.hasBooking,
    group: facts.hasGroup,
    student: facts.hasStudent,
    vehicle: facts.hasVehicle,
    driver: facts.hasDriver,
    trip: facts.hasTrip,
    rental: facts.hasRental,
  };
  return journey.steps.flatMap((id) => (done[id] === null ? [] : [{ id, done: done[id]! }]));
}
