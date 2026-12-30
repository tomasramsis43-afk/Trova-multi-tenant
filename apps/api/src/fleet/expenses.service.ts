// What each vehicle costs, and what it earns. The money is an ordinary expense voucher, so the
// books, its approval policy and a reversal stay the accounting module's.
import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, sub, allocate, compare } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import { createExpenseVoucher, type ExpenseInput } from '../accounting/expense-voucher.js';
import { JournalService } from '../accounting/journal.service.js';
import type { Grants } from '../authz/authz.service.js';
import { branchWhere, type BranchScope } from '../authz/branch-scope.js';
import type { Ctx } from '../restaurant/common.js';
import { audit, billedAmounts, findVehicle, invoiceNets, iso } from './common.js';

export const EXPENSE_KINDS = [
  'fuel',
  'toll',
  'driver',
  'maintenance',
  'insurance',
  'fine',
  'other',
] as const;
export type ExpenseKind = (typeof EXPENSE_KINDS)[number];

const KIND_NAME: Record<ExpenseKind, string> = {
  fuel: 'وقود',
  toll: 'رسوم طريق',
  driver: 'بدل سائق',
  maintenance: 'صيانة',
  insurance: 'تأمين',
  fine: 'مخالفة',
  other: 'مصروف',
};

export interface VehicleExpenseInput extends Omit<ExpenseInput, 'branchId' | 'payee'> {
  kind: ExpenseKind;
  payee?: string;
  tripId?: string;
  odometer?: number;
}

@Injectable()
export class FleetExpensesService {
  constructor(private readonly journal: JournalService) {}

  async record(
    tx: TenantTx,
    ctx: Ctx,
    grants: Grants,
    scope: BranchScope,
    vehicleId: string,
    input: VehicleExpenseInput,
  ) {
    // The odometer is read and raised under the same lock as a delivery.
    await tx.$executeRaw`SELECT 1 FROM fl_vehicles WHERE id = ${vehicleId}::uuid FOR UPDATE`;
    const vehicle = await findVehicle(tx, scope, vehicleId);
    const { kind, payee, tripId, odometer, ...money } = input;
    if (tripId) {
      const trip = await tx.flTrip.findUnique({ where: { id: tripId } });
      if (!trip || trip.vehicleId !== vehicleId || trip.status === 'cancelled') {
        throw new BadRequestException({ code: 'TRIP_NOT_FOUND' });
      }
    }
    if (odometer !== undefined && odometer > vehicle.odometer) {
      await tx.flVehicle.update({
        where: { id: vehicleId },
        data: { odometer },
        select: { id: true },
      });
    }
    const voucher = await createExpenseVoucher(tx, this.journal, ctx, grants, {
      ...money,
      branchId: vehicle.branchId,
      payee: payee ?? `${KIND_NAME[kind]} ${vehicle.plate}`,
      memo: money.memo ?? `${KIND_NAME[kind]}، ${vehicle.plate}`,
    });
    const earlier = await tx.flExpense.findFirst({ where: { entryId: voucher.entryId } });
    if (earlier && (earlier.vehicleId !== vehicleId || earlier.kind !== kind)) {
      throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
    }
    if (!earlier) {
      await tx.flExpense.create({
        data: {
          tenantId: ctx.tenantId,
          vehicleId,
          tripId: tripId ?? null,
          kind,
          entryId: voucher.entryId,
          odometer: odometer ?? null,
          createdBy: ctx.userId,
        },
        select: { id: true },
      });
      await audit(tx, ctx, 'expense.create', 'fl_vehicle', vehicleId, {
        entryId: voucher.entryId,
      });
    }
    return voucher;
  }

  /** The voucher behind each expense: amounts, dates and whether it still stands. */
  private async vouchers(tx: TenantTx, entryIds: string[]) {
    const [entries, vouchers] = await Promise.all([
      tx.journalEntry.findMany({
        where: { id: { in: entryIds } },
        select: { id: true, number: true, date: true, status: true },
      }),
      tx.expenseVoucher.findMany({
        where: { entryId: { in: entryIds } },
        select: { entryId: true, payee: true, net: true, tax: true },
      }),
    ]);
    const money = new Map(vouchers.map((v) => [v.entryId, v]));
    return new Map(
      entries.map((e) => {
        const v = money.get(e.id);
        return [
          e.id,
          {
            number: e.number,
            date: iso(e.date),
            // draft: waiting for approval; reversed: taken back.
            status: e.status,
            payee: v?.payee ?? '',
            net: v?.net.toFixed() ?? '0',
            total: v ? add(v.net.toFixed(), v.tax.toFixed()) : '0',
          },
        ];
      }),
    );
  }

  async list(tx: TenantTx, scope: BranchScope, vehicleId: string) {
    await findVehicle(tx, scope, vehicleId);
    const rows = await tx.flExpense.findMany({
      where: { vehicleId },
      orderBy: { createdAt: 'desc' },
      take: 300,
    });
    const byEntry = await this.vouchers(
      tx,
      rows.map((r) => r.entryId),
    );
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      tripId: r.tripId,
      odometer: r.odometer,
      ...byEntry.get(r.entryId)!,
    }));
  }

  /**
   * A billed contract month is shared by that month's delivered trips of the contract, so each car
   * gets its part on the days it drove, like any trip. A month with no delivered trip is not put
   * on any car.
   */
  private async contractShares(tx: TenantTx, scope: BranchScope, start: Date, end: Date) {
    const first = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
    const bills = await tx.flContractInvoice.findMany({
      where: { month: { gte: first, lte: end } },
    });
    const nets = await invoiceNets(
      tx,
      bills.map((b) => b.invoiceId),
    );
    const shares = new Map<string, string>();
    for (const b of bills) {
      const net = nets.get(b.invoiceId) ?? '0';
      if (compare(net, '0') <= 0) continue;
      const next = new Date(Date.UTC(b.month.getUTCFullYear(), b.month.getUTCMonth() + 1, 1));
      const trips = await tx.flTrip.findMany({
        where: {
          ...branchWhere(scope),
          contractId: b.contractId,
          status: 'delivered',
          tripDate: { gte: b.month, lt: next },
        },
        select: { vehicleId: true, tripDate: true },
        orderBy: { number: 'asc' },
      });
      if (!trips.length) continue;
      const parts = allocate(
        net,
        trips.map(() => '1'),
        2,
      );
      trips.forEach((t, i) => {
        if (t.tripDate < start || t.tripDate > end) return;
        shares.set(t.vehicleId, add(shares.get(t.vehicleId) ?? '0', parts[i]!));
      });
    }
    return shares;
  }

  /** Each vehicle: what its trips billed before tax, what it cost, and the difference. */
  async report(tx: TenantTx, scope: BranchScope, from: string, to: string) {
    const start = toDate(from);
    const end = toDate(to);
    if (start > end) throw new BadRequestException({ code: 'DATES_INVALID' });
    // A car that moved branch keeps its history where it happened, so a car also belongs to the
    // report of a branch that has its trips or rentals.
    const moved =
      scope.kind === 'company'
        ? []
        : [
            ...(await tx.flRental.findMany({
              where: branchWhere(scope),
              select: { vehicleId: true },
              distinct: ['vehicleId'],
            })),
            ...(await tx.flTrip.findMany({
              where: branchWhere(scope),
              select: { vehicleId: true },
              distinct: ['vehicleId'],
            })),
          ].map((x) => x.vehicleId);
    const vehicles = await tx.flVehicle.findMany({
      where: scope.kind === 'company' ? {} : { OR: [branchWhere(scope), { id: { in: moved } }] },
      orderBy: { plate: 'asc' },
      select: { id: true, plate: true, name: true },
    });
    const ids = vehicles.map((v) => v.id);
    const trips = await tx.flTrip.findMany({
      where: {
        ...branchWhere(scope),
        vehicleId: { in: ids },
        status: 'delivered',
        tripDate: { gte: start, lte: end },
      },
      select: {
        id: true,
        vehicleId: true,
        invoiceId: true,
        invoiceLineNo: true,
        contractId: true,
      },
    });
    const earned = await billedAmounts(tx, trips);
    // A returned car earns its invoice before tax, less what credit notes took back.
    const rentals = await tx.flRental.findMany({
      where: {
        ...branchWhere(scope),
        vehicleId: { in: ids },
        status: 'returned',
        returnedOn: { gte: start, lte: end },
      },
      select: { id: true, vehicleId: true, invoiceId: true },
    });
    // A fine counts in the period its invoice is dated, not when the car came back.
    const fineRows = await tx.flRentalFine.findMany({
      where: {
        rentalId: {
          in: (
            await tx.flRental.findMany({
              where: { ...branchWhere(scope), vehicleId: { in: ids } },
              select: { id: true },
            })
          ).map((r) => r.id),
        },
      },
      select: { rentalId: true, invoiceId: true },
    });
    const inPeriod = new Set(
      (
        await tx.salesInvoice.findMany({
          where: { id: { in: fineRows.map((f) => f.invoiceId) }, date: { gte: start, lte: end } },
          select: { id: true },
        })
      ).map((i) => i.id),
    );
    const fines = fineRows.filter((f) => inPeriod.has(f.invoiceId));
    const finedCar = new Map(
      (
        await tx.flRental.findMany({
          where: { id: { in: fines.map((f) => f.rentalId) } },
          select: { id: true, vehicleId: true },
        })
      ).map((r) => [r.id, r.vehicleId]),
    );
    const rented = await invoiceNets(tx, [
      ...rentals.flatMap((r) => r.invoiceId ?? []),
      ...fines.map((f) => f.invoiceId),
    ]);
    const expenses = await tx.flExpense.findMany({
      where: { vehicleId: { in: ids } },
      select: { vehicleId: true, entryId: true },
    });
    const posted = await tx.journalEntry.findMany({
      where: {
        id: { in: expenses.map((e) => e.entryId) },
        status: 'posted',
        date: { gte: start, lte: end },
        ...branchWhere(scope),
      },
      select: { id: true },
    });
    const byEntry = await this.vouchers(
      tx,
      posted.map((p) => p.id),
    );
    const contracted = await this.contractShares(tx, scope, start, end);
    const rows = vehicles.map((v) => {
      const mine = trips.filter((t) => t.vehicleId === v.id);
      const billed = mine.filter((t) => earned.has(t.id));
      const hired = rentals.filter((r) => r.vehicleId === v.id);
      const revenue = add(
        '0',
        ...billed.map((t) => earned.get(t.id)!),
        ...hired.map((r) => rented.get(r.invoiceId!) ?? '0'),
        ...fines
          .filter((f) => finedCar.get(f.rentalId) === v.id)
          .map((f) => rented.get(f.invoiceId) ?? '0'),
        contracted.get(v.id) ?? '0',
      );
      const cost = add(
        '0',
        ...expenses
          .filter((e) => e.vehicleId === v.id)
          .map((e) => byEntry.get(e.entryId)?.net ?? '0'),
      );
      return {
        vehicleId: v.id,
        plate: v.plate,
        name: v.name,
        trips: mine.length + hired.length,
        unbilled: mine.filter((t) => !t.contractId && !earned.has(t.id)).length,
        revenue,
        cost,
        profit: sub(revenue, cost),
      };
    });
    return { from, to, rows };
  }
}
