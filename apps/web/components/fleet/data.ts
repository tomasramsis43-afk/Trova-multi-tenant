export const FLEET = '/v1/fleet';

export interface Options {
  currency: string;
  branches: { id: string; nameAr: string }[];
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
  status: 'active' | 'out_of_service';
  onRoad: boolean;
  registrationExpiry: string | null;
  insuranceExpiry: string | null;
  inspectionExpiry: string | null;
  notes: string | null;
}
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
