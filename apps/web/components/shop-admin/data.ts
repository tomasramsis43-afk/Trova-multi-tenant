import { qtyText } from '../sales/common';
import { tr } from '../../lib/i18n';

export const SHOP = '/v1/shop';

export type OrderStatus = 'new' | 'accepted' | 'shipped' | 'delivered' | 'cancelled';
export type PaymentMethod = 'cod' | 'bank_transfer';
export type DeliveryKind = 'delivery' | 'pickup';

export const ORDER_STATUS: Record<OrderStatus, { text: string; tone: string }> = {
  new: { text: 'جديد', tone: 'is-warn' },
  accepted: { text: 'مقبول', tone: 'is-info' },
  shipped: { text: 'تم الشحن', tone: 'is-info' },
  delivered: { text: 'تم التسليم', tone: 'is-ok' },
  cancelled: { text: 'ملغي', tone: 'is-bad' },
};
/** A pickup order is not shipped: it waits at the shop. */
export const statusOf = (status: OrderStatus, kind?: DeliveryKind) =>
  status === 'shipped' && kind === 'pickup'
    ? { text: tr('جاهز للاستلام'), tone: 'is-info' }
    : ORDER_STATUS[status];

export const PAYMENT: Record<PaymentMethod, string> = {
  cod: 'الدفع عند الاستلام',
  bank_transfer: 'تحويل بنكي',
};

export interface OrderRow {
  id: string;
  number: number;
  status: OrderStatus;
  customerName: string;
  phone: string;
  city: string | null;
  deliveryName: string;
  paymentMethod: PaymentMethod;
  total: string;
  itemsCount: number;
  /** Has a posted invoice. Missing on an older server. */
  invoiced?: boolean;
  createdAt: string;
}
export interface OrderList {
  rows: OrderRow[];
  counts: Partial<Record<OrderStatus, number>>;
  next: string | null;
}

export interface OrderLine {
  itemId: string;
  isDelivery: boolean;
  name: string;
  qty: number | string;
  unitPrice: string;
  /** Set when the price was shown with the tax inside; `unitPrice` stays before tax. */
  grossUnitPrice?: string | null;
  grossDiscount?: string | null;
  taxRate: string;
  net: string;
  tax: string;
  available: number | string | null;
  short: boolean;
}
export interface Match {
  id: string;
  code: string;
  nameAr: string;
  phone: string | null;
}
export interface OrderDetail {
  id: string;
  number: number;
  status: OrderStatus;
  customerName: string;
  phone: string;
  email: string | null;
  city: string | null;
  address: string | null;
  notes: string | null;
  deliveryName: string;
  deliveryKind: DeliveryKind;
  paymentMethod: PaymentMethod;
  netTotal: string;
  taxTotal: string;
  total: string;
  discount: string;
  /** Whether `discount` has the tax inside. Missing on an older server, as the other new fields. */
  discountTax?: 'inside' | 'before' | 'mixed';
  couponCode: string | null;
  lines: OrderLine[];
  warehouse: { id: string; nameAr: string } | null;
  customer: { id: string; code: string; nameAr: string } | null;
  salesOrder: { id: string; number: string | null; status: string } | null;
  invoice: { id: string; number: string | null; status: string } | null;
  matches?: Match[];
  createdAt: string;
  acceptedAt: string | null;
  shippedAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
}

export type Problem = 'NO_PRICE' | 'NO_TAX_CODE' | 'ITEM_INACTIVE';
export const PROBLEM: Record<Problem, string> = {
  NO_PRICE: 'الصنف بلا سعر بيع.',
  NO_TAX_CODE: 'الصنف بلا رمز ضريبة.',
  ITEM_INACTIVE: 'الصنف موقوف.',
};

export interface Product {
  id: string;
  itemId: string;
  sku: string;
  itemName: string;
  title: string | null;
  description: string | null;
  categoryId: string | null;
  isPublished: boolean;
  isFeatured: boolean;
  madeToOrder: boolean;
  position: number;
  parentId: string | null;
  variantLabel: string | null;
  imageIds: string[];
  salePrice: string | null;
  salePriceGross?: string | null;
  priceWithTax: string | null;
  isStocked: boolean;
  available: number | string | null;
  problem: Problem | null;
}
export interface Candidate {
  id: string;
  sku: string;
  nameAr: string;
  salePrice: string | null;
  salePriceGross?: string | null;
  isStocked: boolean;
}
export interface Category {
  id: string;
  name: string;
  position: number;
  products: number;
}

export interface Settings {
  isOpen: boolean;
  warehouseId: string;
  cod: boolean;
  bankTransfer: boolean;
  bankDetails: string | null;
  minOrder: string | null;
  note: string | null;
  priceListId: string | null;
}
export interface Coupon {
  id: string;
  code: string;
  kind: 'percent' | 'amount';
  value: string;
  maxUses: number | null;
  used: number;
  expiresOn: string | null;
  isActive: boolean;
}
export interface DeliveryMethod {
  id: string;
  name: string;
  kind: DeliveryKind;
  fee: string;
  /** Absent on a server that has not been redeployed: the fee is then before tax. */
  feeIncludesTax?: boolean;
  feeWithTax?: string | null;
  freeOver: string | null;
  note: string | null;
  isActive: boolean;
  position: number;
}
export interface SettingsReply {
  settings: Settings | null;
  methods: DeliveryMethod[];
  warehouses: { id: string; nameAr: string }[];
  currency: string;
  siteSlug: string | null;
  sitePublished: boolean;
  priceLists: { id: string; name: string }[];
}

/** A stocked item has no figure until the shop has a warehouse. */
export const stockText = (p: Pick<Product, 'available' | 'madeToOrder' | 'isStocked'>) =>
  p.madeToOrder
    ? tr('حسب الطلب')
    : !p.isStocked
      ? tr('متاح دائمًا')
      : p.available === null
        ? tr('حدد المستودع')
        : qtyText(String(p.available));
