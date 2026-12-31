// Wire shapes of /v1/public/sites/:slug. Money is a decimal string.

export interface Social {
  instagram?: string | null;
  x?: string | null;
  facebook?: string | null;
  tiktok?: string | null;
  snapchat?: string | null;
  youtube?: string | null;
}

export interface PublicProduct {
  id: string;
  name: string;
  price: string;
  imageId: string | null;
  stock: 'in' | 'low' | 'out';
  categoryId: string | null;
  hasVariants?: boolean;
  left?: number | null;
  /** The name of a company offer running on it. */
  offer?: string | null;
}

export interface ProductDetail extends PublicProduct {
  description: string | null;
  imageIds: string[];
  variants: { id: string; label: string; price: string; stock: 'in' | 'low' | 'out' }[];
}

export interface Category {
  id: string;
  name: string;
}

export interface PublicSite {
  name: string;
  tagline: string | null;
  about: string | null;
  accent: string;
  logoId: string | null;
  coverId: string | null;
  services: { title: string; text: string | null; imageId: string | null }[];
  phone: string | null;
  whatsapp: string | null;
  email: string | null;
  address: string | null;
  mapUrl: string | null;
  hours: string | null;
  social: Social;
  contactForm: boolean;
  /** «طلب موعد» is offered; missing on an older server. */
  appointments?: boolean;
  /** «احجز» is offered; missing on an older server. */
  booking?: boolean;
  legal: { legalName: string | null; crNumber: string | null; vatNumber: string | null } | null;
  pages: { slug: string; title: string }[];
  shop: { currency: string; categories: Category[]; featured: PublicProduct[] } | null;
}

export interface BookingChoices {
  today: string;
  last: string;
  maxNights: number;
  arrival: string;
  departure: string;
  currency: string;
  types: { id: string; name: string; maxGuests: number; total: string; available: boolean }[];
}

export interface AppointmentChoices {
  today: string;
  last: string;
  departments: { id: string; name: string }[];
  doctors: { id: string; name: string; departmentId: string }[];
}

export interface Checkout {
  currency: string;
  methods: {
    id: string;
    name: string;
    kind: 'delivery' | 'pickup';
    feeWithTax: string;
    freeOver: string | null;
    note: string | null;
  }[];
  cod: boolean;
  bankTransfer: boolean;
  minOrder: string | null;
  note: string | null;
}

export interface QuoteLine {
  productId: string;
  name: string | null;
  imageId: string | null;
  qty: number;
  price: string | null;
  total: string | null;
  /** The offer taken off this line, and what the line came to before it. */
  offer?: string;
  fullTotal?: string;
  problem: null | 'GONE' | 'OUT' | 'SHORT';
  left?: number | null;
}

/** Whether a coupon's figure has the tax inside; missing on an older server, which means not. */
export type DiscountTax = 'inside' | 'before' | 'mixed';

/** What follows the coupon's name. */
export const discountNote = (t: DiscountTax | undefined) =>
  t === 'inside' ? ' (شامل الضريبة)' : t === 'mixed' ? '' : ' (قبل الضريبة)';

export interface Quote {
  lines: QuoteLine[];
  goods: string;
  delivery: string;
  tax: string;
  total: string;
  discount: string;
  discountTax?: DiscountTax;
  /** The goods before the coupon and the cut itself, both tax included; missing on an older server. */
  fullGoods?: string;
  couponOff?: string;
  couponProblem: 'INVALID' | 'EXPIRED' | 'USED_UP' | null;
  belowMinimum: boolean;
}

export type OrderStatus = 'new' | 'accepted' | 'shipped' | 'delivered' | 'cancelled';

export interface TrackedOrder {
  number: number;
  status: OrderStatus;
  createdAt: string;
  lines: { name: string; qty: number | string; total: string; fullTotal?: string }[];
  couponOff?: string;
  total: string;
  couponCode: string | null;
  discount: string;
  discountTax?: DiscountTax;
  currency: string;
  deliveryName: string;
  deliveryKind: 'delivery' | 'pickup';
  paymentMethod: 'cod' | 'bank_transfer';
  bankDetails?: string | null;
}
