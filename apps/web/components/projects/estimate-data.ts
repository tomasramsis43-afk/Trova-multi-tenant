export const ESTIMATES = '/v1/projects/estimates';

export interface EstimateRow {
  id: string;
  number: number;
  title: string;
  date: string;
  validUntil: string | null;
  status: 'open' | 'converted' | 'rejected';
  projectId: string | null;
  customerName: string | null;
  cost: string;
  price: string;
}

export interface EstimateDetail extends EstimateRow {
  customerId: string;
  customerVatNumber: string | null;
  notes: string | null;
  lines: {
    description: string;
    unit: string | null;
    qty: string;
    unitCost: string;
    unitPrice: string;
  }[];
}
