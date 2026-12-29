'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { useSession } from '../../lib/session';
import type { Account, BranchView } from '../../lib/types';
import type { EInvoice, EtaInvoice } from '../e-invoicing/data';
import type { ProjectRef } from '../projects/data';
import { salesMessage } from './common';

export interface Customer {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  vatNumber: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  // Missing on a server that has not been redeployed yet.
  street?: string | null;
  buildingNo?: string | null;
  district?: string | null;
  city?: string | null;
  postalCode?: string | null;
  countryCode?: string | null;
  idScheme?: string | null;
  idNumber?: string | null;
  paymentTermsDays: number;
  creditLimit: string | null;
  /** Missing on a server that has not been redeployed yet. */
  priceListId?: string | null;
  isActive: boolean;
}

export interface PriceList {
  id: string;
  name: string;
  isActive: boolean;
  itemCount: number;
}

export interface PriceListRow {
  itemId: string;
  sku: string;
  nameAr: string;
  salePrice: string | null;
  unitPrice: string;
  /** Set when the price was typed with the tax inside. Missing on an older server, as below. */
  unitPriceGross?: string | null;
  salePriceGross?: string | null;
}

/** A customer's own price of an item. */
export interface ListPrice {
  itemId: string;
  unitPrice: string;
  unitPriceGross?: string | null;
}

export interface TaxCode {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  rate: string;
  category: 'S' | 'Z' | 'E' | 'O';
  exemptionCode?: string | null;
  isActive: boolean;
}

export interface Item {
  id: string;
  sku: string;
  nameAr: string;
  baseUnit: string;
  tracking: 'none' | 'batch' | 'serial';
  salePrice: string | number | null;
  /** What the customer pays, on an item priced with the tax inside; `salePrice` follows from it. */
  salePriceGross?: string | null;
  isStocked?: boolean;
  saleTaxCodeId: string | null;
  isActive: boolean;
  /** Other units it is sold in. Missing on a server that has not been redeployed yet. */
  units?: { unit: string; factor: string }[];
}

export interface Warehouse {
  id: string;
  branchId: string;
  code: string;
  nameAr: string;
  isActive: boolean;
}

export interface DocLine {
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
  /** What was typed and billed on a foreign document; the amounts above are converted. */
  fxUnitPrice?: string | null;
  fxDiscount?: string | null;
  fxNet?: string | null;
  fxTax?: string | null;
  lotCode: string | null;
  /** Typed in another unit; qty and unitPrice stay in the base unit. */
  pack?: { unit: string; factor: string; qty: string; unitPrice: string } | null;
  /**
   * The price and discount as typed with the tax inside, of one pack on a pack line; the ones
   * above stay before tax. Missing on an older server.
   */
  grossUnitPrice?: string | null;
  grossDiscount?: string | null;
  /** On a sales order: how much of the line is already on an invoice. */
  invoicedQty?: string;
}

export interface Invoice {
  salespersonId?: string | null;
  salesperson?: { id: string; name: string } | null;
  id: string;
  number: string | null;
  status: 'draft' | 'pending_approval' | 'posted' | 'rejected';
  date: string;
  dueDate: string;
  warehouseId: string;
  customerId: string;
  memo: string | null;
  netTotal: string;
  taxTotal: string;
  total: string;
  /** Set on a foreign invoice; the amounts above stay in the company's currency. */
  currency?: string | null;
  fxRate?: string | null;
  fxNetTotal?: string | null;
  fxTaxTotal?: string | null;
  fxTotal?: string | null;
  lines: DocLine[];
  eInvoice?: EInvoice | EtaInvoice | null;
  /** Missing on a server that has not been redeployed yet. */
  projectId?: string | null;
  project?: ProjectRef | null;
  /** Set on a debit note. All four are missing on a server not redeployed yet. */
  /** Set on a debit note even when its original is out of reach and so not named. */
  isDebitNote?: boolean;
  correctsInvoiceId?: string | null;
  correctsNumber?: string | null;
  correctionReason?: string | null;
  debitNotes?: { id: string; number: string | null; status: string; total: string }[];
  /** Whether «تصحيح الفاتورة» may be offered. All three are missing on an older server. */
  correctable?: boolean;
  /** The invoice made in this one's place, and the one this was made in place of. */
  replacedBy?: { id: string; number: string | null } | null;
  replaces?: { id: string; number: string | null } | null;
}

export interface Order extends Omit<Invoice, 'status' | 'dueDate'> {
  status: 'draft' | 'pending_approval' | 'confirmed' | 'rejected' | 'cancelled' | 'converted';
  validUntil: string | null;
  sourceId: string | null;
  invoiceId: string | null;
  /** Missing on a server that has not been redeployed yet. */
  leadId?: string | null;
  /** The invoices made from this order. Missing on a server not redeployed yet. */
  invoiceIds?: string[];
  /** What was left to invoice was given up. */
  closedAt?: string | null;
  closeReason?: string | null;
}

export interface ListRow {
  id: string;
  /** Credit notes that lower a price without taking goods back. */
  priceOnly?: boolean;
  number: string | null;
  status: string;
  date: string;
  dueDate?: string;
  customerId: string;
  invoiceId?: string;
  total: string;
  /** Sales invoices and credit notes, and only foreign ones have them set. */
  currency?: string | null;
  fxTotal?: string | null;
}

export interface CreditNote {
  id: string;
  /** The note lowers the price and takes no goods back. */
  priceOnly?: boolean;
  number: string | null;
  status: 'draft' | 'pending_approval' | 'posted' | 'rejected';
  date: string;
  invoiceId: string;
  customerId: string;
  reason: string;
  netTotal: string;
  taxTotal: string;
  total: string;
  /** Set on a note of a foreign invoice; the amounts above stay in the company's currency. */
  currency?: string | null;
  fxRate?: string | null;
  fxNetTotal?: string | null;
  fxTaxTotal?: string | null;
  fxTotal?: string | null;
  lines: {
    lineNo: number;
    invoiceLineNo: number;
    qty: string;
    net: string;
    tax: string;
    fxNet?: string | null;
    fxTax?: string | null;
  }[];
  eInvoice?: EInvoice | EtaInvoice | null;
}

export interface ReceiptRow {
  id: string;
  number: string;
  date: string;
  customerId: string;
  /** Cash that came in, in the company's currency. */
  amount: string;
  /** Set on a receipt of foreign invoices. */
  currency?: string | null;
  fxAmount?: string | null;
}

export interface Receipt extends ReceiptRow {
  branchId: string;
  /** Missing on a server that has not been redeployed yet. */
  account?: { code: string; nameAr: string; nameEn: string } | null;
  accountId: string;
  withheld?: string;
  reference: string | null;
  memo: string | null;
  /** No invoice id: it is in a branch the reader has no access to. */
  allocations: { invoiceId: string | null; amount: string; fxAmount?: string | null }[];
  reversal: { date: string; reason: string } | null;
  /** Saudi VAT on advances. Missing on a server that has not been redeployed yet. */
  untaxedAdvance?: string;
  advances?: AdvanceInvoice[];
}

export interface AdvanceInvoice {
  id: string;
  number: string;
  date: string;
  rate: string;
  gross: string;
  net: string;
  tax: string;
  releasedGross: string;
  releasedTax: string;
  releases: {
    id: string;
    number: string;
    date: string;
    reason: 'allocation' | 'refund' | 'reversal';
    invoiceId: string | null;
    gross: string;
    tax: string;
  }[];
  eInvoice: EInvoice | null;
}

export interface AdvanceTaxCode {
  id: string;
  nameAr: string;
  rate: string;
}

export interface OpenInvoice {
  id: string;
  number: string;
  date: string;
  dueDate: string;
  total: string;
  open: string;
  /** The last three are set on a foreign invoice only. */
  currency?: string;
  fxOpen?: string;
  fxRate?: string;
}

/** The branches and accounts a receipt picks from, for users without those screens too. */
export async function receiptOptions(): Promise<{
  branches: BranchView[];
  accounts: Account[];
  withholdingRates?: { id: string; name: string; rate: string }[];
  advanceTaxCodes?: AdvanceTaxCode[];
}> {
  try {
    const found = await api<{
      branches: BranchView[];
      accounts: Account[];
      withholdingRates?: { id: string; name: string; rate: string }[];
      advanceTaxCodes?: AdvanceTaxCode[];
    }>('/v1/sales/receipts/options');
    if (Array.isArray(found.accounts) && Array.isArray(found.branches)) return found;
  } catch {
    // A server that has not been redeployed yet: the two lists it is made of.
  }
  const [branches, accounts] = await Promise.all([
    api<BranchView[]>('/v1/branches'),
    api<Account[]>('/v1/accounting/accounts'),
  ]);
  return { branches, accounts };
}

export const CUSTOMERS = '/v1/sales/customers';
export const ITEMS = '/v1/inventory/items';
export const PRICE_LISTS = '/v1/sales/price-lists';

/**
 * A server list that only has a search and a 200-row limit: rows found by any search are
 * kept, so a picked row does not disappear when the user searches again.
 */
export function useSearchList<T extends { id: string }>(path: string) {
  const { access } = useSession();
  const [rows, setRows] = useState<Map<string, T>>(new Map());
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const search = useCallback(
    async (q: string) => {
      const p = new URLSearchParams({ limit: '200' });
      if (q.trim()) p.set('q', q.trim());
      try {
        const list = await api<T[]>(`${path}?${p}`);
        setRows((m) => new Map([...m, ...list.map((r) => [r.id, r] as const)]));
        setError(null);
      } catch (err) {
        setError(salesMessage(err));
      } finally {
        setReady(true);
      }
    },
    [path],
  );
  useEffect(() => {
    setRows(new Map());
    void search('');
  }, [search, access.companyId]);
  return { rows: [...rows.values()], byId: rows, ready, error, search };
}

/** One customer by id: the server has no such read, so its pages are walked. */
export async function findCustomer(id: string): Promise<Customer | null> {
  for (let offset = 0; offset < 10_000; offset += 200) {
    const rows = await api<Customer[]>(
      `${CUSTOMERS}?limit=200${offset ? `&offset=${offset}` : ''}`,
    );
    const found = rows.find((c) => c.id === id);
    if (found || rows.length < 200) return found ?? null;
  }
  return null;
}

export const customerLabel = (c: Customer | undefined) => (c ? `${c.code} ${c.nameAr}` : '—');
export const itemLabel = (i: Item | undefined) => (i ? `${i.sku} ${i.nameAr}` : '—');
