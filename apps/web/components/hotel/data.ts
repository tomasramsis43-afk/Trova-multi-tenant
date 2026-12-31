export const HOTEL = '/v1/hotel';

export interface Options {
  currency: string;
  saleTaxId: string | null;
  branches: {
    id: string;
    nameAr: string;
    accounts: { id: string; code: string; nameAr: string }[];
  }[];
  taxCodes: { id: string; nameAr: string; rate: string }[];
}
export interface RoomType {
  id: string;
  name: string;
  nightlyPrice: string;
  weekendPrice: string | null;
  monthlyPrice: string | null;
  maxGuests: number;
  isActive: boolean;
}
export interface Season {
  id: string;
  typeId: string;
  name: string;
  from: string;
  to: string;
  price: string;
  weekendPrice: string | null;
}
export interface Brief {
  id?: string;
  number?: string;
  guest?: string;
  arrival: string;
  departure: string;
}
export interface BoardRoom {
  id: string;
  branchId: string;
  number: string;
  floor: string | null;
  typeId: string;
  type: string;
  state: 'clean' | 'dirty' | 'out_of_order';
  cleaner: string | null;
  mine: boolean;
  occupied: boolean;
  departing: boolean;
  stay: Brief | null;
  arriving: Brief | null;
}
export interface Board {
  today: string;
  rooms: BoardRoom[];
}
export interface FreeRoom {
  id: string;
  branchId: string;
  number: string;
  type: string;
  nightlyPrice: string;
  total: string;
  varies: boolean;
  monthlyPrice: string | null;
  maxGuests: number;
}
export type Status = 'booked' | 'checked_in' | 'checked_out' | 'cancelled' | 'no_show';
export interface ReservationRow {
  id: string;
  number: string;
  status: Status;
  room: string;
  guest: string;
  arrival: string;
  departure: string;
  nightlyRate: string;
  monthlyRate: string | null;
}
export interface Guest {
  name: string;
  idType: 'national' | 'residence' | 'passport' | 'gcc';
  idNumber: string;
  nationality: string;
}
export interface Bill {
  nights: number;
  room: string;
  services: string;
  fee: string;
  total: string;
  departure: string;
}
export interface Payment {
  receiptId: string;
  number: string;
  date: string;
  amount: string;
  left: string;
  reversed: boolean;
}
export interface Rent {
  invoiceId: string;
  number: string;
  from: string;
  to: string;
  total: string;
  owed: string;
}
export interface Stay extends ReservationRow {
  /** Set for an apartment let by the month; rent is invoiced month by month. */
  monthlyRate: string | null;
  billedUntil: string | null;
  rent?: Rent[];
  nextRent?: { from: string; to: string; total: string } | null;
  branchId: string;
  roomId: string;
  customerId: string;
  groupId: string | null;
  nightRates: { day: string; rate: string }[] | null;
  phone: string | null;
  today: string;
  adults: number;
  children: number;
  source: string | null;
  notes: string | null;
  guests: Guest[];
  charges: {
    id: string;
    goods: boolean;
    description: string;
    qty: string;
    unitPrice: string;
    amount: string;
  }[];
  bill: Bill | null;
  leaveNow?: Bill | null;
  invoiceId: string | null;
  invoiceNumber?: string | null;
  invoiceTotal?: string | null;
  cancelled?: boolean;
  owed?: string;
  deposits: string;
  payments: Payment[];
}

export interface Statement {
  number: string;
  status: Status;
  guest: string;
  phone: string | null;
  arrival: string;
  departure: string;
  adults: number;
  children: number;
  today: string;
  type: string;
  room: string;
  invoiceNumber: string | null;
  lines: { description: string; qty: string; unitPrice: string; total: string }[];
  total: string;
  paid: string;
  balance: string;
  payments: { number: string; date: string; amount: string }[];
}

export interface GroupRow {
  id: string;
  name: string;
  customer: string;
  rooms: number;
  inside: number;
  open: boolean;
  arrival: string | null;
  departure: string | null;
}
export interface Group {
  id: string;
  name: string;
  branchId: string;
  customer: string;
  phone: string | null;
  rooms: {
    id: string;
    number: string;
    room: string;
    status: Status;
    arrival: string;
    departure: string;
    total: string | null;
  }[];
  total: string;
  leaveNowTotal: string | null;
  deposits: string;
  invoiceId: string | null;
  waiting: boolean;
  inside: number;
}

export interface BookingRequest {
  id: string;
  status: 'pending' | 'confirmed' | 'declined';
  name: string;
  phone: string;
  typeId: string;
  type: string;
  arrival: string;
  departure: string;
  guests: number;
  note: string | null;
  createdAt: string;
  declineReason: string | null;
  reservationId: string | null;
  number: string | null;
  /** The booking it became: the desk may have changed its days. */
  booking: { status: Status; arrival: string; departure: string } | null;
}

export interface Goods {
  id: string;
  nameAr: string;
  price: string | null;
  available: string;
}

export const STATUS_TEXT: Record<Status, { text: string; tone: string }> = {
  booked: { text: 'محجوز', tone: 'is-info' },
  checked_in: { text: 'مقيم', tone: 'is-ok' },
  checked_out: { text: 'غادر', tone: '' },
  cancelled: { text: 'ملغي', tone: 'is-bad' },
  no_show: { text: 'لم يحضر', tone: 'is-warn' },
};
export const ROOM_STATE: Record<BoardRoom['state'], { text: string; tone: string }> = {
  clean: { text: 'نظيفة', tone: 'is-ok' },
  dirty: { text: 'تحتاج تنظيف', tone: 'is-warn' },
  out_of_order: { text: 'خارج الخدمة', tone: 'is-bad' },
};
/** Where a booking came from; kept as the desk chose it. */
export const SOURCES = ['مباشر', 'هاتف', 'واتساب', 'موقع الفندق', 'منصة حجز', 'شركة'];

export const ID_TYPES: Record<Guest['idType'], string> = {
  national: 'هوية وطنية',
  residence: 'إقامة',
  passport: 'جواز سفر',
  gcc: 'هوية خليجية',
};
