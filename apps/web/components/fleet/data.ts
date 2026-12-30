export const FLEET = '/v1/fleet';

export interface Options {
  currency: string;
  saleTaxId?: string | null;
  branches: {
    id: string;
    nameAr: string;
    /** Cash and bank accounts this branch's desk may receive into. */
    accounts: { id: string; code: string; nameAr: string }[];
  }[];
  taxCodes: { id: string; nameAr: string; rate: string }[];
  accounts: { id: string; code: string; nameAr: string; type: 'asset' | 'expense' }[];
}
export interface Vehicle {
  id: string;
  branchId: string;
  plate: string;
  name: string;
  year: number | null;
  odometer: number;
  dailyRate: string | null;
  weeklyRate: string | null;
  monthlyRate: string | null;
  lateHourRate: string | null;
  status: 'active' | 'out_of_service';
  onRoad: boolean;
  registrationExpiry: string | null;
  insuranceExpiry: string | null;
  inspectionExpiry: string | null;
  notes: string | null;
  serviceDue: boolean;
  inService: boolean;
}
export interface Upkeep {
  plans: {
    id: string;
    name: string;
    everyKm: number | null;
    everyMonths: number | null;
    lastKm: number;
    lastDate: string;
    due: 'due' | 'soon' | 'ok';
    nextKm: number | null;
    nextDate: string | null;
  }[];
  blocks: { id: string; fromDate: string; untilDate: string; reason: string }[];
}
/** The fuel gauge in eighths of a tank. */
export const FUEL = ['فارغ', '1/8', '1/4', '3/8', '1/2', '5/8', '3/4', '7/8', 'ممتلئ'];
export interface Driver {
  id: string;
  branchId: string;
  name: string;
  phone: string | null;
  licenseNumber: string | null;
  licenseExpiry: string | null;
  isActive: boolean;
}
export type TripStatus = 'planned' | 'started' | 'delivered' | 'cancelled';
export interface Trip {
  id: string;
  number: string;
  branchId: string;
  vehicleId: string;
  plate: string;
  driverId: string;
  driver: string;
  customerId: string;
  customer: string;
  origin: string;
  destination: string;
  cargo: string | null;
  tripDate: string;
  price: string;
  status: TripStatus;
  invoiceId: string | null;
  notes: string | null;
  consigneeName: string | null;
  consigneePhone: string | null;
  cargoQty: string | null;
  receivedBy: string | null;
  deliveryNotes: string | null;
  deliveredOn: string | null;
  returnOfId: string | null;
  returnOf: string | null;
  hasReturn: boolean;
  contractId: string | null;
  contract: string | null;
}
export interface TripDetail extends Trip {
  vehicle: string;
  driverPhone: string | null;
  licenseNumber: string | null;
  customerPhone: string | null;
  odometerStart: number | null;
  odometerEnd: number | null;
}
export interface Contract {
  id: string;
  number: string;
  branchId: string;
  customerId: string;
  customer: string;
  description: string;
  monthlyPrice: string;
  taxCodeId: string;
  startDate: string;
  endDate: string | null;
  trips: number;
  billed: { month: string; invoiceId: string }[];
  due: string[];
}
export type ExpenseKind =
  'fuel' | 'toll' | 'driver' | 'maintenance' | 'insurance' | 'fine' | 'other';
export interface VehicleExpense {
  id: string;
  kind: ExpenseKind;
  tripId: string | null;
  odometer: number | null;
  number: string | null;
  date: string;
  status: 'posted' | 'draft' | 'reversed';
  payee: string;
  net: string;
  total: string;
}
export interface ReportRow {
  vehicleId: string;
  plate: string;
  name: string;
  trips: number;
  unbilled: number;
  revenue: string;
  cost: string;
  profit: string;
}

export const TRIP_STATUS: Record<TripStatus, { text: string; tone: string }> = {
  planned: { text: 'مخططة', tone: 'is-info' },
  started: { text: 'في الطريق', tone: 'is-warn' },
  delivered: { text: 'تم التسليم', tone: 'is-ok' },
  cancelled: { text: 'ملغية', tone: 'is-bad' },
};

export const EXPENSE_KINDS: Record<ExpenseKind, string> = {
  fuel: 'وقود',
  toll: 'رسوم طريق',
  driver: 'بدل سائق',
  maintenance: 'صيانة',
  insurance: 'تأمين',
  fine: 'مخالفة',
  other: 'أخرى',
};

/** A paper that lapses within a month needs attention now. */
export const WARN_DAYS = 30;

export const daysLeft = (date: string, today: string): number =>
  Math.round((Date.parse(date) - Date.parse(today)) / 86_400_000);

export type RentalStatus = 'booked' | 'active' | 'returned' | 'cancelled';
export interface RentalRow {
  id: string;
  number: string;
  status: RentalStatus;
  plate: string;
  customer: string;
  startDate: string;
  endDate: string;
  dailyRate: string;
}
export interface FreeCar {
  id: string;
  plate: string;
  name: string;
  dailyRate: string | null;
  weeklyRate: string | null;
  monthlyRate: string | null;
  lateHourRate: string | null;
}
export interface Rental extends RentalRow {
  branchId: string;
  today: string;
  vehicle: string;
  odometer: number;
  phone: string | null;
  kmPerDay: number | null;
  extraKmPrice: string;
  renterName: string | null;
  renterIdNumber: string | null;
  licenseNumber: string | null;
  licenseExpiry: string | null;
  kmOut: number | null;
  kmIn: number | null;
  returnedOn: string | null;
  notes: string | null;
  weeklyRate: string | null;
  monthlyRate: string | null;
  lateHourRate: string | null;
  pickupTime: string | null;
  returnTime: string | null;
  fuelOut: number | null;
  fuelIn: number | null;
  conditionOut: string | null;
  conditionIn: string | null;
  extraDriverName: string | null;
  extraDriverLicense: string | null;
  extraDriverLicenseExpiry: string | null;
  returnBranchId: string | null;
  dropoffFee: string;
  fines: {
    id: string;
    description: string;
    amount: string;
    date: string;
    invoiceId: string;
    invoiceNumber: string | null;
    owed: string;
  }[];
  charges: { id: string; description: string; amount: string }[];
  payments: {
    receiptId: string;
    number: string;
    date: string;
    amount: string;
    left: string;
    reversed: boolean;
  }[];
  deposits: string;
  invoiceId: string | null;
  invoiceNumber: string | null;
  invoiceTotal: string | null;
  owed: string;
}
export interface Quote {
  days: number;
  parts: { unit: 'month' | 'week' | 'day'; qty: number; price: string }[];
  rent: string;
  lateHours: number;
  lateAmount: string;
  dropoffFee: string;
  extraKm: number;
  extraKmAmount: string;
  charges: string;
  total: string;
  deposits: string;
}

export const RENTAL_STATUS: Record<RentalStatus, { text: string; tone: string }> = {
  booked: { text: 'محجوزة', tone: 'is-info' },
  active: { text: 'مع العميل', tone: 'is-warn' },
  returned: { text: 'رجعت', tone: 'is-ok' },
  cancelled: { text: 'ملغية', tone: 'is-bad' },
};
