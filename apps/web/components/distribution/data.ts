'use client';

import { api } from '../../lib/api';
import { DISTRIBUTION_ERRORS } from '../../lib/messages/distribution';
import { canCompany } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { useLoad } from '../purchases/common';

export const DIST = '/v1/distribution';

/** Sunday first, as the API counts them. */
export const WEEKDAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

export type Outcome = 'sold' | 'visited' | 'no_sale' | 'closed';
export const OUTCOME: Record<Outcome, { text: string; tone: string }> = {
  sold: { text: 'بيع', tone: 'is-ok' },
  visited: { text: 'تمت الزيارة', tone: 'is-info' },
  no_sale: { text: 'بدون بيع', tone: 'is-warn' },
  closed: { text: 'المحل مغلق', tone: 'is-bad' },
};

export interface Rep {
  id: string;
  name: string;
  userId: string | null;
  login: string | null;
  phone: string | null;
  vehiclePlate: string | null;
  branchId: string;
  van: { id: string; code: string; nameAr: string } | null;
  isActive: boolean;
}
export interface RouteRow {
  id: string;
  name: string;
  rep: { id: string; name: string };
  weekdays: number[];
  isActive: boolean;
  stops: number;
}
export interface Shop {
  id: string;
  code: string;
  nameAr: string;
  phone: string | null;
  city: string | null;
  district: string | null;
  street?: string | null;
}
export interface RouteDetail {
  id: string;
  name: string;
  repId: string;
  weekdays: number[];
  isActive: boolean;
  stops: Shop[];
}
export interface Round {
  date: string;
  rep: { id: string; name: string } | null;
  stops: {
    route: string | null;
    customer: Shop;
    visit: {
      outcome: Outcome;
      reason: string | null;
      note: string | null;
      visitedAt: string;
    } | null;
  }[];
}
export interface Summary {
  date: string;
  reps: { id: string; name: string; planned: number; visited: number; noSale: number }[];
}

export interface PickItem {
  id: string;
  sku: string;
  nameAr: string;
  baseUnit: string;
  tracking: string;
}
export interface Load {
  id: string;
  rep: { id: string; name: string };
  status: 'requested' | 'loaded' | 'rejected';
  note: string | null;
  createdAt: string;
  lines: {
    lineNo: number;
    itemId: string;
    name: string;
    unit: string;
    tracking: string;
    qty: string;
    qtyLoaded: string | null;
  }[];
}
export interface VanStock {
  repId: string | null;
  warehouseId: string | null;
  items: {
    itemId: string;
    sku: string;
    name: string;
    unit: string;
    tracking: string;
    qty: string;
  }[];
}
export const LOAD_STATUS: Record<Load['status'], { text: string; tone: string }> = {
  requested: { text: 'في الانتظار', tone: 'is-warn' },
  loaded: { text: 'حُمِّل', tone: 'is-ok' },
  rejected: { text: 'مرفوض', tone: 'is-bad' },
};

export function useDistributionAccess() {
  const { access } = useSession();
  // No distribution route takes a right held for one branch only.
  const may = (p: string) => canCompany(access, `distribution.${p}`);
  return { access, may, writable: access.subscription.writable };
}

export const useReps = () => useLoad(() => api<Rep[]>(`${DIST}/reps`), '', DISTRIBUTION_ERRORS);
