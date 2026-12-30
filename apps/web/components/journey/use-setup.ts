'use client';

import { compare } from '@trova/money';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { daysBetween } from '../../lib/cash-timeline';
import { readFlag, writeFlag } from '../../lib/device-flags';
import { journeyOf, setupSteps, type SetupStep } from '../../lib/journey';
import { today } from '../../lib/ledger';
import { can, canCompany, type Access } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { PROJECTS, type ProjectRow } from '../projects/data';
import { R, type Area, type Menu } from '../restaurant/data';
import { RE, type Property } from '../real-estate/data';
import { SHOP, type SettingsReply } from '../shop-admin/data';

/** Projects looked into for a contract or for work left to claim. */
const LOOKED = 10;

const mayBill = (access: Access) =>
  access.modules.includes('projects') &&
  access.modules.includes('sales') &&
  can(access, 'projects.projects.view') &&
  can(access, 'projects.finance.view') &&
  !access.branchOnly?.includes('projects.projects.view');

/** Claims go out about once a month: one made lately is not asked for again. */
const CLAIM_EVERY_DAYS = 25;

interface Contract {
  contract: { qty: string; claimedQty: string }[];
  claims?: { date: string }[];
}

const billingOf = (id: string) =>
  api<Contract>(`${PROJECTS}/${id}/billing`).then(
    (b) => ({ contract: b.contract ?? [], claims: b.claims ?? [] }),
    () => ({ contract: [], claims: [] }),
  );

/** Running projects with contract value not claimed yet, and no recent claim. */
export async function projectsToClaim(access: Access): Promise<ProjectRow[]> {
  if (
    !mayBill(access) ||
    !can(access, 'projects.projects.manage') ||
    !can(access, 'sales.invoices.create')
  )
    return [];
  const rows = await api<ProjectRow[]>(PROJECTS);
  const running = rows.filter((r) => r.status === 'active').slice(0, LOOKED);
  const open = await Promise.all(
    running.map(async (p) => {
      const { contract, claims } = await billingOf(p.id);
      const left = contract.some((l) => compare(l.claimedQty, l.qty) < 0);
      const recent = claims.some((c) => daysBetween(c.date, today()) < CLAIM_EVERY_DAYS);
      return left && !recent ? p : null;
    }),
  );
  return open.filter((p) => p !== null);
}

export interface Setup {
  steps: SetupStep[];
  complete: boolean;
  /** A project that still needs its contract lines. */
  bareProject: string | null;
  /** The company lacks accounts, a tax code, a warehouse or a service item. */
  starterMissing: boolean;
  /** The company has a VAT number. */
  registered: boolean;
  /** Its details were read and say whether it is registered, so `registered` is not a guess. */
  companyKnown: boolean;
  /** Retail: stock items that have no tax code yet, so the till does not show them. */
  untaxed: string[];
}

interface ItemRow {
  id: string;
  isStocked?: boolean;
  isActive?: boolean;
  salePrice?: string | null;
  saleTaxCodeId?: string | null;
}

/** Whether the till would show anything, and what is one tax code short of it. */
async function sellable() {
  const rows: ItemRow[] = [];
  for (let offset = 0; offset < 2000; offset += 200) {
    const page = await api<ItemRow[]>(`/v1/inventory/items?limit=200&offset=${offset}`);
    rows.push(...page);
    if (page.length < 200 || page.some((r) => r.salePrice != null && r.saleTaxCodeId)) break;
  }
  const priced = rows.filter((r) => r.isActive !== false && r.salePrice != null);
  return {
    has: priced.some((r) => r.saleTaxCodeId),
    untaxed: priced.filter((r) => !r.saleTaxCodeId).map((r) => r.id),
  };
}

/** Whether there is anything on the menu, and a table, in any branch within reach. */
async function diningRoom() {
  const branches = await api<{ id: string }[]>(`${R}/branches`);
  if (!branches.length) return null;
  const menu = await api<Menu>(`${R}/menu?branchId=${branches[0]!.id}`);
  let tables = false;
  for (const b of branches.slice(0, LOOKED)) {
    const floor = await api<{ areas: Area[] }>(`${R}/floor?branchId=${b.id}`);
    if (floor.areas.some((a) => a.tables.some((t) => t.isActive))) {
      tables = true;
      break;
    }
  }
  return { menu: menu.sections.some((s) => s.items.length > 0), tables };
}

/** Whether the shop can be seen and ordered from. */
async function shopOpen() {
  const s = await api<SettingsReply>(`${SHOP}/settings`);
  return Boolean(s.settings?.isOpen && s.sitePublished);
}

/** Whether a unit was ever let or sold; null for who may read neither. */
async function signed(access: Access): Promise<boolean | null> {
  const paths = [
    can(access, 'realestate.leases.view') ? `${RE}/leases` : null,
    can(access, 'realestate.sales.view') ? `${RE}/sales` : null,
  ].filter((p) => p !== null);
  if (!paths.length) return null;
  const lists = await Promise.all(paths.map((p) => api<unknown[]>(p)));
  return lists.some((l) => l.length > 0);
}

async function firstContract() {
  const all = await Promise.all(
    ['', '?status=done'].map((q) => api<ProjectRow[]>(`${PROJECTS}${q}`)),
  );
  const rows = all.flat().slice(0, LOOKED);
  for (const p of rows) {
    if ((await billingOf(p.id)).contract.length) return { has: true, bare: null };
  }
  return { has: false, bare: rows[0]?.id ?? null };
}

/** The starter writes across apps, so it takes the right to each of them (as the server asks). */
export const mayStart = (access: Access) =>
  access.subscription.writable &&
  [
    'accounting.accounts.manage',
    'sales.settings.manage',
    'inventory.items.manage',
    'inventory.warehouses.manage',
  ].every((p) => canCompany(access, p));

async function starterGaps(access: Access): Promise<boolean> {
  if (!mayStart(access)) return false;
  const lists = await Promise.allSettled([
    api<unknown[]>('/v1/accounting/accounts'),
    api<unknown[]>('/v1/sales/tax-codes'),
    api<unknown[]>('/v1/inventory/warehouses'),
    api<{ isStocked?: boolean }[]>('/v1/inventory/items?limit=200'),
    access.modules.includes('pos')
      ? api<unknown[]>('/v1/sales/customers?limit=1')
      : Promise.resolve(null),
  ]);
  // Only what was answered counts: a list that could not be read is not a missing one.
  const [accounts, taxes, warehouses, items, customers] = lists.map((l) =>
    l.status === 'fulfilled' && Array.isArray(l.value) ? l.value : null,
  );
  // The accounts production posts to: without them no order can start.
  const noMfgAccounts =
    journeyOf(access.company.sector)?.kind === 'factory' &&
    access.modules.includes('manufacturing') &&
    canCompany(access, 'manufacturing.settings.manage') &&
    (await api<{ saved?: boolean }>('/v1/manufacturing/settings').then(
      (r) => r?.saved === false,
      () => false,
    ));
  // What parts are expensed to: without it none can be issued to an order.
  const noMaintAccount =
    journeyOf(access.company.sector)?.kind === 'service' &&
    access.modules.includes('maintenance') &&
    canCompany(access, 'maintenance.settings.manage') &&
    (await api<{ saved?: boolean }>('/v1/maintenance/settings').then(
      (r) => r?.saved === false,
      () => false,
    ));
  return (
    noMfgAccounts ||
    noMaintAccount ||
    accounts?.length === 0 ||
    taxes?.length === 0 ||
    warehouses?.length === 0 ||
    customers?.length === 0 ||
    (['projects', 'service'].includes(journeyOf(access.company.sector)?.kind ?? '') &&
      items != null &&
      !(items as { isStocked?: boolean }[]).some((i) => i.isStocked === false))
  );
}

async function load(access: Access): Promise<Setup> {
  const journey = journeyOf(access.company.sector)!;
  const projects = journey.kind === 'projects';
  const retail = journey.kind === 'retail';
  const factory = journey.kind === 'factory' && access.modules.includes('manufacturing');
  const restaurant =
    journey.kind === 'restaurant' &&
    access.modules.includes('restaurant') &&
    can(access, 'restaurant.orders.view');
  const service = journey.kind === 'service' && access.modules.includes('maintenance');
  const online = journey.kind === 'online' && access.modules.includes('shop');
  const clinic = journey.kind === 'clinic' && access.modules.includes('clinic');
  const distribution = journey.kind === 'distribution' && access.modules.includes('distribution');
  const property = journey.kind === 'property' && access.modules.includes('real_estate');
  const lodging = journey.kind === 'lodging' && access.modules.includes('hotel');
  const fleet = access.modules.includes('fleet');
  const transport = journey.kind === 'transport' && fleet;
  const renting = journey.kind === 'rental' && fleet;
  const any = (path: string) =>
    api<unknown[]>(path).then(
      (r) => r.length > 0,
      () => null,
    );
  const education =
    journey.kind === 'education' &&
    access.modules.includes('school') &&
    can(access, 'school.students.view');
  const [
    company,
    customers,
    project,
    items,
    sale,
    recipe,
    stock,
    place,
    order,
    part,
    web,
    open,
    doctor,
    patient,
    rep,
    route,
    units,
    contracts,
    rooms,
    bookings,
    classes,
    vehicles,
    drivers,
    trips,
    rentals,
  ] = await Promise.all([
    can(access, 'company.settings.view')
      ? api<{ legalName: string; vatNumber: string | null }>('/v1/company').catch(() => null)
      : null,
    projects && access.modules.includes('sales') && can(access, 'sales.customers.view')
      ? api<unknown[]>('/v1/sales/customers?limit=1').then(
          (r) => r.length > 0,
          () => null,
        )
      : null,
    projects && mayBill(access) ? firstContract().catch(() => null) : null,
    (retail || distribution) &&
    access.modules.includes('inventory') &&
    can(access, 'inventory.items.view')
      ? sellable().catch(() => null)
      : null,
    // A kitchen's bills are paid at the same till.
    (retail || restaurant) && access.modules.includes('pos') && can(access, 'pos.sales.view')
      ? api<unknown[]>('/v1/pos/sales?limit=1').then(
          (r) => r.length > 0,
          () => null,
        )
      : null,
    factory && canCompany(access, 'manufacturing.recipes.view')
      ? api<unknown[]>('/v1/manufacturing/recipes').then(
          (r) => r.length > 0,
          () => null,
        )
      : null,
    factory && canCompany(access, 'inventory.stock.view')
      ? api<{ qty: string }[]>('/v1/inventory/stock').then(
          (r) => r.some((x) => compare(x.qty, '0') > 0),
          () => null,
        )
      : null,
    restaurant ? diningRoom().catch(() => null) : null,
    service && canCompany(access, 'maintenance.orders.view')
      ? api<unknown[]>('/v1/maintenance/orders?limit=1').then(
          (r) => r.length > 0,
          () => null,
        )
      : null,
    service && access.modules.includes('inventory') && canCompany(access, 'inventory.stock.view')
      ? api<{ qty: string }[]>('/v1/inventory/stock').then(
          (r) => r.some((x) => compare(x.qty, '0') > 0),
          () => null,
        )
      : null,
    online && can(access, 'shop.orders.view')
      ? api<{ total: number }>(`${SHOP}/products?published=true&limit=1`).then(
          (r) => r.total > 0,
          () => null,
        )
      : null,
    online && canCompany(access, 'shop.settings.manage') ? shopOpen().catch(() => null) : null,
    clinic && canCompany(access, 'clinic.setup.manage')
      ? api<unknown[]>('/v1/clinic/doctors').then(
          (r) => r.length > 0,
          () => null,
        )
      : null,
    clinic && canCompany(access, 'clinic.patients.manage')
      ? api<{ total: number }>('/v1/clinic/patients?limit=1').then(
          (r) => r.total > 0,
          () => null,
        )
      : null,
    distribution && canCompany(access, 'distribution.setup.manage')
      ? api<unknown[]>('/v1/distribution/reps').then(
          (r) => r.length > 0,
          () => null,
        )
      : null,
    distribution && canCompany(access, 'distribution.setup.manage')
      ? api<unknown[]>('/v1/distribution/routes').then(
          (r) => r.length > 0,
          () => null,
        )
      : null,
    property && can(access, 'realestate.properties.view')
      ? api<Property[]>(`${RE}/properties`).then(
          (r) => r.some((p) => p.units.length > 0),
          () => null,
        )
      : null,
    property ? signed(access).catch(() => null) : null,
    lodging && can(access, 'hotel.rooms.view')
      ? api<{ rooms: unknown[] }>('/v1/hotel/board').then(
          (r) => r.rooms.length > 0,
          () => null,
        )
      : null,
    lodging && can(access, 'hotel.reservations.view')
      ? api<unknown[]>('/v1/hotel/reservations').then(
          (r) => r.length > 0,
          () => null,
        )
      : null,
    education
      ? api<{ students: number }[]>('/v1/school/groups?kind=class').catch(() => null)
      : null,
    (transport || renting) && can(access, 'fleet.vehicles.view') ? any('/v1/fleet/vehicles') : null,
    transport && can(access, 'fleet.vehicles.view') ? any('/v1/fleet/drivers') : null,
    transport && can(access, 'fleet.trips.view') ? any('/v1/fleet/trips') : null,
    renting && can(access, 'fleet.rentals.view') ? any('/v1/fleet/rentals') : null,
  ]);
  const steps = setupSteps(journey, {
    // Only who may edit the company is asked to fill it in.
    company: can(access, 'company.settings.manage') ? company : null,
    noVat: readFlag('no-vat', access.companyId),
    hasCustomer: customers,
    hasContract: project?.has ?? null,
    hasItem: items?.has ?? null,
    hasSale: sale,
    hasRecipe: recipe,
    hasStock: stock,
    hasMenu: place?.menu ?? null,
    hasTables: place?.tables ?? null,
    hasOrder: order,
    hasPart: part,
    hasProduct: web,
    hasOpenShop: open,
    hasDoctor: doctor,
    hasPatient: patient,
    hasRep: rep,
    hasRoute: route,
    hasProperty: units,
    hasLease: contracts,
    hasRooms: rooms,
    hasBooking: bookings,
    hasGroup: classes ? classes.length > 0 : null,
    hasStudent: classes ? classes.some((c) => c.students > 0) : null,
    hasVehicle: vehicles,
    hasDriver: drivers,
    hasTrip: trips,
    hasRental: rentals,
  });
  const complete = steps.every((s) => s.done);
  return {
    steps,
    complete,
    bareProject: project?.bare ?? null,
    starterMissing: complete ? false : await starterGaps(access),
    registered: Boolean(company?.vatNumber),
    // No number and nobody said «not registered»: it may simply not be filled in yet.
    companyKnown:
      company !== null && Boolean(company.vatNumber || readFlag('no-vat', access.companyId)),
    // Only a till hides them.
    untaxed: access.modules.includes('pos') ? (items?.untaxed ?? []) : [],
  };
}

/**
 * The first steps of a company with a road, read from its data. Once all are done this device
 * remembers it for this user and asks no more: only the checklist shows them, and it is gone.
 */
export function useSetup(enabled: boolean) {
  const { me, access } = useSession();
  const userId = me.user.id;
  const [data, setData] = useState<Setup | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    // The activity too: another one has other steps.
    const who = `${access.companyId}:${userId}:${access.company.sector}`;
    if (readFlag('setup-done', who)) {
      setData(null);
      return;
    }
    let stop = false;
    load(access).then(
      (s) => {
        if (stop) return;
        // A step missing from the list could not be read: that is not done.
        // The company step is not asked of who may not edit the company.
        const steps = journeyOf(access.company.sector)!.steps.filter(
          (id) => id !== 'company' || can(access, 'company.settings.manage'),
        );
        if (s.complete && s.steps.length === steps.length) writeFlag('setup-done', who, true);
        setData(s);
      },
      () => !stop && setData(null),
    );
    return () => {
      stop = true;
    };
  }, [enabled, access.companyId, access.company.sector, userId, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data: enabled ? data : null, reload };
}
