import type { ProjectRef } from '../projects/data';
export interface Supplier {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  vatNumber: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  paymentTermsDays: number;
  isActive: boolean;
}
export type DocStatus = 'draft' | 'pending_approval' | 'posted' | 'rejected';
export interface InvoiceRow {
  id: string;
  number: string | null;
  supplierRef: string;
  status: DocStatus;
  date: string;
  dueDate: string;
  supplierId: string;
  total: string;
  /** Set on an invoice in another currency; `total` stays in the company's. */
  currency?: string | null;
  fxTotal?: string | null;
}
/** Typed in another unit; qty and unitPrice stay in the base unit. */
export interface Pack {
  unit: string;
  factor: string;
  qty: string;
  unitPrice: string;
}
export interface InvoiceLine {
  pack?: Pack | null;
  lineNo: number;
  itemId: string;
  description: string | null;
  qty: string;
  unitPrice: string;
  discount: string;
  taxCodeId: string;
  taxRate: string;
  net: string;
  tax: string;
  lotCode: string | null;
  expiryDate: string | null;
  orderLineId: string | null;
  receiptLineId: string | null;
  receivedValue: string | null;
  fxUnitPrice?: string | null;
  fxDiscount?: string | null;
  fxNet?: string | null;
  fxTax?: string | null;
}
export interface Invoice extends InvoiceRow {
  fxRate?: string | null;
  fxNetTotal?: string | null;
  fxTaxTotal?: string | null;
  projectId?: string | null;
  project?: ProjectRef | null;
  orderId: string | null;
  branchId: string;
  warehouseId: string;
  memo: string | null;
  netTotal: string;
  taxTotal: string;
  journalEntryId: string | null;
  lines: InvoiceLine[];
}
export interface Item {
  id: string;
  sku: string;
  nameAr: string;
  tracking: 'none' | 'batch' | 'serial';
  isActive: boolean;
  baseUnit?: string;
  saleTaxCodeId?: string | null;
  /** Other units it is bought in. Missing on a server that has not been redeployed yet. */
  units?: { unit: string; factor: string }[];
}
export interface Named {
  id: string;
  code: string;
  nameAr: string;
  isActive: boolean;
}
export interface TaxCode extends Named {
  rate: string;
  category: string;
}
export type PostResult =
  { status: 'posted'; number: string } | { status: 'pending_approval'; requestId: string };
export interface PaymentRow {
  id: string;
  number: string;
  date: string;
  supplierId: string;
  /** Cash that left, in the company's currency. */
  amount: string;
  /** Set on a payment of foreign invoices: what was paid, in their currency. */
  currency?: string | null;
  fxAmount?: string | null;
}
export interface Payment extends PaymentRow {
  branchId: string;
  accountId: string;
  withheld?: string;
  reference: string | null;
  memo: string | null;
  allocations: { invoiceId: string | null; amount: string; fxAmount?: string | null }[];
  reversal: { date: string; reason: string } | null;
}
export interface OpenInvoice {
  id: string;
  number: string;
  date: string;
  dueDate: string;
  total: string;
  open: string;
  /** Set on a foreign invoice; `total` and `open` stay in the company's currency. */
  currency?: string | null;
  fxOpen?: string | null;
}
export interface ReturnRow {
  id: string;
  /** Lowers the price and sends no goods back. */
  priceOnly?: boolean;
  number: string | null;
  status: DocStatus;
  date: string;
  invoiceId: string;
  supplierId: string;
  total: string;
  currency?: string | null;
  fxTotal?: string | null;
}
export interface ReturnDoc extends ReturnRow {
  reason: string;
  netTotal: string;
  taxTotal: string;
  fxRate?: string | null;
  fxNetTotal?: string | null;
  fxTaxTotal?: string | null;
  lines: {
    lineNo: number;
    invoiceLineNo: number;
    qty: string;
    net: string;
    tax: string;
    fxNet?: string | null;
    fxTax?: string | null;
  }[];
}
export type OrderStatus =
  'draft' | 'pending_approval' | 'confirmed' | 'closed' | 'rejected' | 'cancelled';
export type OrderPart = 'none' | 'partial' | 'full';
export interface OrderRow {
  id: string;
  number: string | null;
  status: OrderStatus;
  date: string;
  expectedDate: string | null;
  supplierId: string;
  supplierName: string;
  total: string;
  received: OrderPart | null;
  billed: OrderPart;
}
export interface OrderLine {
  id: string;
  lineNo: number;
  itemId: string;
  sku: string;
  itemName: string;
  tracking: Item['tracking'];
  baseUnit?: string;
  pack?: Pack | null;
  isStocked: boolean;
  description: string | null;
  qty: string;
  unitPrice: string;
  discount: string;
  taxCodeId: string;
  net: string;
  tax: string;
  receivedQty: string;
  billedQty: string;
}
export interface Order {
  projectId?: string | null;
  project?: ProjectRef | null;
  id: string;
  number: string | null;
  status: OrderStatus;
  date: string;
  expectedDate: string | null;
  warehouseId: string;
  supplierId: string;
  supplierName: string;
  memo: string | null;
  netTotal: string;
  taxTotal: string;
  total: string;
  lines: OrderLine[];
}
/** What an invoice for an order can hold now. */
export interface Billable {
  orderId: string;
  number: string;
  supplierId: string;
  warehouseId: string;
  lines: {
    orderLineId: string;
    receiptLineId: string | null;
    receiptNumber: string | null;
    lotCode: string | null;
    itemId: string;
    sku: string;
    itemName: string;
    description: string | null;
    qty: string;
    unitPrice: string;
    pack?: Pack | null;
    discount: string;
    taxCodeId: string;
  }[];
}
export type ReceiptStatus = 'draft' | 'posted' | 'reversed';
export interface ReceiptRow {
  id: string;
  number: string | null;
  status: ReceiptStatus;
  date: string;
  deliveryRef: string | null;
  orderId: string;
  orderNumber: string;
  supplierName: string;
}
export interface Receipt extends ReceiptRow {
  memo: string | null;
  value: string;
  reversal: { date: string; reason: string } | null;
  lines: {
    id: string;
    lineNo: number;
    orderLineId: string;
    itemId: string;
    sku: string;
    itemName: string;
    baseUnit?: string;
    pack?: Pack | null;
    qty: string;
    value: string;
    lotCode: string | null;
    expiryDate: string | null;
  }[];
}
