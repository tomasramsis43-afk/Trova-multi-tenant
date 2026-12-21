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
}
export interface InvoiceLine {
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
}
export interface Invoice extends InvoiceRow {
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
}
export interface Named {
  id: string;
  code: string;
  nameAr: string;
  isActive: boolean;
}
export interface TaxCode extends Named {
  rate: string;
}
export type PostResult =
  { status: 'posted'; number: string } | { status: 'pending_approval'; requestId: string };
export interface PaymentRow {
  id: string;
  number: string;
  date: string;
  supplierId: string;
  amount: string;
}
export interface Payment extends PaymentRow {
  branchId: string;
  accountId: string;
  reference: string | null;
  memo: string | null;
  allocations: { invoiceId: string; amount: string }[];
  reversal: { date: string; reason: string } | null;
}
export interface OpenInvoice {
  id: string;
  number: string;
  date: string;
  dueDate: string;
  total: string;
  open: string;
}
export interface ReturnRow {
  id: string;
  number: string | null;
  status: DocStatus;
  date: string;
  invoiceId: string;
  supplierId: string;
  total: string;
}
export interface ReturnDoc extends ReturnRow {
  reason: string;
  netTotal: string;
  taxTotal: string;
  lines: { lineNo: number; invoiceLineNo: number; qty: string; net: string; tax: string }[];
}
