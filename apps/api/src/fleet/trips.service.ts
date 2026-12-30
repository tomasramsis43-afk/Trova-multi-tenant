// Trips: who goes where, for whom and for how much, and billing the delivered ones.
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { toDate } from '../accounting/dates.js';
import { branchWhere, type BranchScope } from '../authz/branch-scope.js';
import { companyDay } from '../clinic/common.js';
import { requireExact } from '../real-estate/common.js';
import { isDuplicate, type Ctx } from '../restaurant/common.js';
import { nextSalesNumber } from '../sales/posting.js';
import { SalesInvoiceService } from '../sales/sales-invoice.service.js';
import { expectNotInService } from './upkeep.service.js';
import {
  audit,
  billedAmounts,
  findVehicle,
  iso,
  lockTrip,
  requireBranch,
  type Billing,
} from './common.js';

export type TripStatus = 'planned' | 'started' | 'delivered' | 'cancelled';

export interface TripInput {
  vehicleId: string;
  driverId: string;
  customerId: string;
  origin: string;
  destination: string;
  cargo?: string | null;
  tripDate: string;
  price: string;
  notes?: string | null;
}
export type TripPatch = Partial<TripInput>;

export interface InvoiceTripsInput {
  tripIds: string[];
  taxCodeId: string;
}

@Injectable()
export class TripsService {
  constructor(private readonly invoices: SalesInvoiceService) {}

  async list(
    tx: TenantTx,
    scope: BranchScope,
    q: { status?: TripStatus; unbilled?: boolean; open?: boolean; vehicleId?: string },
  ) {
    const rows = await tx.flTrip.findMany({
      where: {
        ...branchWhere(scope),
        ...(q.status ? { status: q.status } : {}),
        ...(q.vehicleId ? { vehicleId: q.vehicleId } : {}),
        ...(q.open ? { status: { in: ['planned', 'started'] } } : {}),
        ...(q.unbilled ? { status: 'delivered' } : {}),
      },
      orderBy: [{ tripDate: 'desc' }, { number: 'desc' }],
      // Work still to do is never cut off: trips to drive, and trips to bill (filtered below).
      take: q.unbilled || q.open ? undefined : 300,
    });
    const billed = await billedAmounts(tx, rows);
    const shown = q.unbilled ? rows.filter((t) => !billed.has(t.id)) : rows;
    const [vehicles, drivers, customers] = await Promise.all([
      tx.flVehicle.findMany({
        where: { id: { in: shown.map((t) => t.vehicleId) } },
        select: { id: true, plate: true },
      }),
      tx.flDriver.findMany({
        where: { id: { in: shown.map((t) => t.driverId) } },
        select: { id: true, name: true },
      }),
      tx.customer.findMany({
        where: { id: { in: shown.map((t) => t.customerId) } },
        select: { id: true, nameAr: true },
      }),
    ]);
    const plate = new Map(vehicles.map((v) => [v.id, v.plate]));
    const driver = new Map(drivers.map((d) => [d.id, d.name]));
    const customer = new Map(customers.map((c) => [c.id, c.nameAr]));
    return shown.map((t) => ({
      id: t.id,
      number: t.number,
      branchId: t.branchId,
      vehicleId: t.vehicleId,
      plate: plate.get(t.vehicleId) ?? '',
      driverId: t.driverId,
      driver: driver.get(t.driverId) ?? '',
      customerId: t.customerId,
      customer: customer.get(t.customerId) ?? '',
      origin: t.origin,
      destination: t.destination,
      cargo: t.cargo,
      tripDate: iso(t.tripDate),
      price: t.price.toFixed(),
      status: t.status,
      invoiceId: billed.has(t.id) ? t.invoiceId : null,
      notes: t.notes,
    }));
  }

  private async expectParts(
    tx: TenantTx,
    branchId: string,
    input: Pick<TripInput, 'vehicleId' | 'driverId' | 'customerId'>,
  ): Promise<void> {
    const vehicle = await tx.flVehicle.findUnique({ where: { id: input.vehicleId } });
    if (!vehicle || vehicle.branchId !== branchId) {
      throw new NotFoundException({ code: 'VEHICLE_NOT_FOUND' });
    }
    if (vehicle.status !== 'active') throw new ConflictException({ code: 'VEHICLE_OUT' });
    const driver = await tx.flDriver.findUnique({ where: { id: input.driverId } });
    if (!driver || driver.branchId !== branchId || !driver.isActive) {
      throw new NotFoundException({ code: 'DRIVER_NOT_FOUND' });
    }
    const customer = await tx.customer.findUnique({
      where: { id: input.customerId },
      select: { isActive: true },
    });
    if (!customer?.isActive) throw new BadRequestException({ code: 'CUSTOMER_NOT_FOUND' });
  }

  async create(tx: TenantTx, ctx: Ctx, scope: BranchScope, input: TripInput) {
    const vehicle = await findVehicle(tx, scope, input.vehicleId);
    await this.expectParts(tx, vehicle.branchId, input);
    await requireExact(tx, input.price);
    const branch = await tx.branch.findUniqueOrThrow({
      where: { id: vehicle.branchId },
      select: { code: true },
    });
    const date = toDate(input.tripDate);
    // Held so that workshop days cannot be recorded between the check and the trip.
    await tx.$executeRaw`SELECT 1 FROM fl_vehicles WHERE id = ${input.vehicleId}::uuid FOR UPDATE`;
    await expectNotInService(tx, input.vehicleId, date);
    const number = await nextSalesNumber(
      tx,
      ctx.tenantId,
      vehicle.branchId,
      branch.code,
      'TRP',
      date.getUTCFullYear(),
    );
    const trip = await tx.flTrip.create({
      data: {
        tenantId: ctx.tenantId,
        branchId: vehicle.branchId,
        number,
        vehicleId: input.vehicleId,
        driverId: input.driverId,
        customerId: input.customerId,
        origin: input.origin,
        destination: input.destination,
        cargo: input.cargo ?? null,
        tripDate: date,
        price: input.price,
        notes: input.notes ?? null,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'trip.create', 'fl_trip', trip.id, { number });
    return { id: trip.id, number };
  }

  private async expectUnbilled(tx: TenantTx, trip: Billing & { id: string }): Promise<void> {
    if ((await billedAmounts(tx, [trip])).size) {
      throw new ConflictException({ code: 'TRIP_BILLED' });
    }
  }

  async update(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    id: string,
    patch: TripPatch,
  ): Promise<void> {
    const trip = await lockTrip(tx, scope, id);
    if (trip.status === 'cancelled') throw new ConflictException({ code: 'TRIP_CLOSED' });
    await this.expectUnbilled(tx, trip);
    // Once the truck has left, who drove and on what is history.
    const moved =
      (patch.vehicleId && patch.vehicleId !== trip.vehicleId) ||
      (patch.driverId && patch.driverId !== trip.driverId);
    if (moved && trip.status !== 'planned') throw new ConflictException({ code: 'TRIP_STARTED' });
    if (moved || (patch.customerId && patch.customerId !== trip.customerId)) {
      await this.expectParts(tx, trip.branchId, {
        vehicleId: patch.vehicleId ?? trip.vehicleId,
        driverId: patch.driverId ?? trip.driverId,
        customerId: patch.customerId ?? trip.customerId,
      });
    }
    if (patch.price !== undefined) await requireExact(tx, patch.price);
    if ((patch.vehicleId || patch.tripDate) && trip.status === 'planned') {
      await tx.$executeRaw`SELECT 1 FROM fl_vehicles WHERE id = ${patch.vehicleId ?? trip.vehicleId}::uuid FOR UPDATE`;
      await expectNotInService(
        tx,
        patch.vehicleId ?? trip.vehicleId,
        patch.tripDate ? toDate(patch.tripDate) : trip.tripDate,
      );
    }
    await tx.flTrip.update({
      where: { id },
      data: {
        vehicleId: patch.vehicleId,
        driverId: patch.driverId,
        customerId: patch.customerId,
        origin: patch.origin,
        destination: patch.destination,
        cargo: patch.cargo,
        tripDate: patch.tripDate ? toDate(patch.tripDate) : undefined,
        price: patch.price,
        notes: patch.notes,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'trip.update', 'fl_trip', id, { price: patch.price });
  }

  /** Planned → started → delivered; a trip that will not happen is cancelled. */
  async move(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    id: string,
    input: { status: Exclude<TripStatus, 'planned'>; odometer?: number },
  ): Promise<void> {
    const trip = await lockTrip(tx, scope, id);
    const allowed: Record<string, TripStatus[]> = {
      started: ['planned'],
      delivered: ['planned', 'started'],
      cancelled: ['planned', 'started'],
    };
    if (!allowed[input.status]!.includes(trip.status as TripStatus)) {
      throw new ConflictException({ code: 'TRIP_CLOSED' });
    }
    await tx.$executeRaw`SELECT 1 FROM fl_vehicles WHERE id = ${trip.vehicleId}::uuid FOR UPDATE`;
    const vehicle = await tx.flVehicle.findUniqueOrThrow({ where: { id: trip.vehicleId } });
    if (input.status === 'started' && vehicle.status !== 'active') {
      throw new ConflictException({ code: 'VEHICLE_OUT' });
    }
    if (
      input.status === 'started' &&
      (await tx.flRental.count({ where: { vehicleId: trip.vehicleId, status: 'active' } }))
    ) {
      throw new ConflictException({ code: 'VEHICLE_RENTED' });
    }
    if (input.status === 'started') {
      await expectNotInService(tx, trip.vehicleId, toDate(await companyDay(tx, ctx.tenantId)));
    }
    const odometer = input.status === 'cancelled' ? undefined : input.odometer;
    if (
      odometer !== undefined &&
      odometer < (input.status === 'delivered' ? (trip.odometerStart ?? 0) : vehicle.odometer)
    ) {
      throw new BadRequestException({ code: 'ODOMETER_BACKWARDS' });
    }
    try {
      await tx.flTrip.update({
        where: { id },
        data: {
          status: input.status,
          ...(input.status === 'started' ? { odometerStart: odometer } : {}),
          ...(input.status === 'delivered' ? { odometerEnd: odometer } : {}),
        },
        select: { id: true },
      });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'VEHICLE_OR_DRIVER_BUSY' });
      throw err;
    }
    if (odometer !== undefined && odometer > vehicle.odometer) {
      await tx.flVehicle.update({
        where: { id: vehicle.id },
        data: { odometer },
        select: { id: true },
      });
    }
    await audit(tx, ctx, `trip.${input.status}`, 'fl_trip', id);
  }

  private async tripItem(tx: TenantTx, ctx: Ctx): Promise<string> {
    await tx.$executeRaw`
      INSERT INTO fl_settings (tenant_id) VALUES (${ctx.tenantId}::uuid) ON CONFLICT DO NOTHING`;
    await tx.$executeRaw`SELECT 1 FROM fl_settings WHERE tenant_id = ${ctx.tenantId}::uuid FOR UPDATE`;
    const s = await tx.flSettings.findUniqueOrThrow({ where: { tenantId: ctx.tenantId } });
    if (s.tripItemId) return s.tripItemId;
    let sku = 'TRIP';
    for (let n = 2; await tx.item.count({ where: { sku } }); n++) sku = `TRIP-${n}`;
    const item = await tx.item.create({
      data: {
        tenantId: ctx.tenantId,
        sku,
        nameAr: 'خدمة نقل',
        nameEn: 'Transport service',
        baseUnit: 'رحلة',
        isStocked: false,
      },
      select: { id: true },
    });
    await tx.flSettings.update({
      where: { tenantId: ctx.tenantId },
      data: { tripItemId: item.id },
      select: { tenantId: true },
    });
    return item.id;
  }

  /** One invoice for delivered trips of one customer in one branch: a line each. */
  async invoice(tx: TenantTx, ctx: Ctx, scope: BranchScope, input: InvoiceTripsInput) {
    const ids = [...new Set(input.tripIds)].sort();
    const trips = [];
    // Locked in a fixed order, so two bills of the same trips queue instead of both passing.
    for (const id of ids) trips.push(await lockTrip(tx, scope, id));
    const first = trips[0]!;
    if (trips.some((t) => t.customerId !== first.customerId || t.branchId !== first.branchId)) {
      throw new BadRequestException({ code: 'TRIPS_MIXED' });
    }
    if (trips.some((t) => t.status !== 'delivered')) {
      throw new ConflictException({ code: 'TRIP_NOT_DELIVERED' });
    }
    if ((await billedAmounts(tx, trips)).size) {
      throw new ConflictException({ code: 'TRIP_BILLED' });
    }
    if (trips.some((t) => t.price.isZero())) {
      throw new BadRequestException({ code: 'TRIP_HAS_NO_PRICE' });
    }
    const tax = await tx.taxCode.findUnique({
      where: { id: input.taxCodeId },
      select: { isActive: true },
    });
    if (!tax?.isActive) throw new BadRequestException({ code: 'TAX_CODE_NOT_FOUND' });
    requireBranch(scope, first.branchId, 'TRIP_NOT_FOUND');
    const warehouse = await tx.warehouse.findFirst({
      where: { branchId: first.branchId, isActive: true },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    if (!warehouse) throw new ConflictException({ code: 'BRANCH_HAS_NO_WAREHOUSE' });
    const itemId = await this.tripItem(tx, ctx);
    const doc = await this.invoices.createDraft(tx, ctx, scope, {
      customerId: first.customerId,
      warehouseId: warehouse.id,
      date: toDate(await companyDay(tx, ctx.tenantId)),
      memo: `رحلات نقل: ${trips.map((t) => t.number).join('، ')}`.slice(0, 500),
      lines: trips.map((t) => ({
        itemId,
        description: `${t.number} ${t.origin} ← ${t.destination} (${iso(t.tripDate)})`,
        qty: '1',
        unitPrice: t.price.toFixed(),
        taxCodeId: input.taxCodeId,
      })),
    });
    const posted = await this.invoices.postOrSubmit(tx, ctx, scope, doc.id);
    if (posted.status !== 'posted') throw new ConflictException({ code: 'INVOICE_NEEDS_APPROVAL' });
    // Lines are numbered in the order they were given.
    for (const [i, t] of trips.entries()) {
      await tx.flTrip.update({
        where: { id: t.id },
        data: { invoiceId: doc.id, invoiceLineNo: i + 1 },
        select: { id: true },
      });
    }
    await audit(tx, ctx, 'trips.invoice', 'sales_invoice', doc.id, { trips: ids.length });
    return { invoiceId: doc.id };
  }
}
