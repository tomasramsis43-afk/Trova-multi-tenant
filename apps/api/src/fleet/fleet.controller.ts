import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { DateOnly } from '../accounting/dates.js';
import { ExpenseBody } from '../accounting/expense-voucher.js';
import { SessionGuard } from '../auth/session.guard.js';
import { AuthzService } from '../authz/authz.service.js';
import {
  BranchScoped,
  BranchShared,
  branchScope,
  COMPANY_SCOPE,
  scopeFor,
} from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireAnyPermission,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { receivingAccounts } from '../sales/receipt.service.js';
import { ctxOf, inTenant, text, uuid } from '../restaurant/common.js';
import { deskScope } from './common.js';
import { FleetContractsService } from './contracts.service.js';
import { EXPENSE_KINDS, FleetExpensesService } from './expenses.service.js';
import { FleetRegistryService } from './registry.service.js';
import { RentalsService } from './rentals.service.js';
import { TripsService } from './trips.service.js';
import { FleetUpkeepService } from './upkeep.service.js';

const money = z.string().regex(/^\d{1,12}(\.\d{1,4})?$/);
const km = z.number().int().min(0).max(100_000_000);
const day = DateOnly.nullable().optional();

const Vehicle = {
  plate: text(30),
  name: text(120),
  year: z.number().int().min(1950).max(2100).nullable().optional(),
  odometer: km.optional(),
  registrationExpiry: day,
  insuranceExpiry: day,
  inspectionExpiry: day,
  dailyRate: money
    .refine((v) => Number(v) > 0)
    .nullable()
    .optional(),
  weeklyRate: money
    .refine((v) => Number(v) > 0)
    .nullable()
    .optional(),
  monthlyRate: money
    .refine((v) => Number(v) > 0)
    .nullable()
    .optional(),
  lateHourRate: money
    .refine((v) => Number(v) > 0)
    .nullable()
    .optional(),
  notes: text(500).nullable().optional(),
};
const VehicleBody = z.strictObject({ ...Vehicle, branchId: uuid });
const VehiclePatch = z
  .strictObject({ ...Vehicle, status: z.enum(['active', 'out_of_service']) })
  .partial();
const Driver = {
  name: text(120),
  phone: text(30).nullable().optional(),
  licenseNumber: text(40).nullable().optional(),
  licenseExpiry: day,
};
const DriverBody = z.strictObject({ ...Driver, branchId: uuid });
const DriverPatch = z.strictObject({ ...Driver, isActive: z.boolean() }).partial();
const Trip = {
  vehicleId: uuid,
  driverId: uuid,
  customerId: uuid,
  origin: text(120),
  destination: text(120),
  cargo: text(200).nullable().optional(),
  tripDate: DateOnly,
  price: money,
  notes: text(500).nullable().optional(),
};
const Waybill = {
  consigneeName: text(120).nullable().optional(),
  consigneePhone: text(30).nullable().optional(),
  cargoQty: text(80).nullable().optional(),
};
const TripBody = z.strictObject({
  ...Trip,
  ...Waybill,
  returnOfId: uuid.optional(),
  contractId: uuid.optional(),
});
const TripPatch = z.strictObject({ ...Trip, ...Waybill }).partial();
const TripQuery = z.strictObject({
  status: z.enum(['planned', 'started', 'delivered', 'cancelled']).optional(),
  unbilled: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  open: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  vehicleId: uuid.optional(),
});
const MoveBody = z.strictObject({
  status: z.enum(['started', 'delivered', 'cancelled']),
  odometer: km.optional(),
  receivedBy: text(120).optional(),
  deliveryNotes: text(500).nullable().optional(),
});
const ProofBody = z.strictObject({
  receivedBy: text(120),
  deliveryNotes: text(500).nullable().optional(),
});
const ContractBody = z.strictObject({
  branchId: uuid,
  customerId: uuid,
  description: text(300),
  monthlyPrice: money.refine((v) => Number(v) > 0),
  taxCodeId: uuid,
  startDate: DateOnly,
  endDate: DateOnly.nullable().optional(),
});
const ContractPatch = z
  .strictObject({
    description: text(300),
    monthlyPrice: money.refine((v) => Number(v) > 0),
    taxCodeId: uuid,
    endDate: DateOnly.nullable(),
  })
  .partial();
const BillMonthBody = z.strictObject({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) });
const InvoiceBody = z.strictObject({
  tripIds: z.array(uuid).min(1).max(100),
  taxCodeId: uuid,
});
const ExpenseBodyFleet = ExpenseBody.omit({ branchId: true, payee: true, projectId: true }).extend({
  kind: z.enum(EXPENSE_KINDS),
  payee: text(160).optional(),
  tripId: uuid.optional(),
  odometer: km.optional(),
});
const positive = money.refine((v) => Number(v) > 0);
const fuel = z.number().int().min(0).max(8);
const PlanBody = z.strictObject({
  name: text(120),
  everyKm: z.number().int().min(1).max(1_000_000).nullable().optional(),
  everyMonths: z.number().int().min(1).max(120).nullable().optional(),
  lastKm: km.optional(),
  lastDate: DateOnly.optional(),
});
const DoneBody = z.strictObject({ date: DateOnly, odometer: km });
const BlockBody = z.strictObject({ fromDate: DateOnly, untilDate: DateOnly, reason: text(200) });
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const Rental = {
  startDate: DateOnly,
  endDate: DateOnly,
  dailyRate: positive,
  notes: text(500).nullable().optional(),
};
const RentalBody = z.strictObject({
  ...Rental,
  vehicleId: uuid,
  customerId: uuid,
  taxCodeId: uuid,
  kmPerDay: z.number().int().min(1).max(100_000).nullable().optional(),
  extraKmPrice: money.optional(),
  weeklyRate: money
    .refine((v) => Number(v) > 0)
    .nullable()
    .optional(),
  monthlyRate: money
    .refine((v) => Number(v) > 0)
    .nullable()
    .optional(),
  lateHourRate: money
    .refine((v) => Number(v) > 0)
    .nullable()
    .optional(),
  returnBranchId: uuid.nullable().optional(),
  dropoffFee: money.optional(),
});
const RentalPatch = z.strictObject({ ...Rental, kmOut: km }).partial();
const RentalQuery = z.strictObject({
  open: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});
const PeriodQuery = z.strictObject({
  startDate: DateOnly,
  endDate: DateOnly,
  except: uuid.optional(),
});
const HandOverBody = z.strictObject({
  renterName: text(160),
  renterIdNumber: text(40),
  licenseNumber: text(40),
  licenseExpiry: DateOnly,
  kmOut: km,
  pickupTime: clock.optional(),
  fuelOut: fuel.optional(),
  conditionOut: text(1000).nullable().optional(),
  extraDriver: z
    .strictObject({ name: text(160), licenseNumber: text(40), licenseExpiry: DateOnly })
    .nullable()
    .optional(),
});
const QuoteQuery = z.strictObject({
  returnDate: DateOnly,
  kmIn: z.coerce.number().int().min(0).max(100_000_000),
  returnTime: clock.optional(),
  returnBranchId: uuid.optional(),
});
const ReturnBody = z.strictObject({
  returnDate: DateOnly,
  returnTime: clock.optional(),
  returnBranchId: uuid.optional(),
  fuelIn: fuel.optional(),
  conditionIn: text(1000).nullable().optional(),
  kmIn: km,
  total: money,
  accountId: uuid.optional(),
  amount: money,
  onAccount: z.boolean().optional(),
});
const ChargeBody = z.strictObject({
  description: text(200),
  amount: positive,
  requestId: uuid.optional(),
});
const FineBody = z.strictObject({
  requestId: uuid,
  description: text(200),
  amount: positive,
  fineDate: DateOnly,
  taxCodeId: uuid.optional(),
  useDeposit: z.boolean().optional(),
});
const TermsBody = z.strictObject({ rentalTerms: text(6000).nullable() });
const MoneyBody = z.strictObject({ requestId: uuid, accountId: uuid, amount: positive });
const CollectBody = MoneyBody.extend({ invoiceId: uuid.optional() });
const ReportQuery = z.strictObject({ from: DateOnly, to: DateOnly });

@Controller('fleet')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('fleet')
export class FleetController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: FleetRegistryService,
    private readonly trips: TripsService,
    private readonly expenses: FleetExpensesService,
    private readonly rentals: RentalsService,
    private readonly upkeep: FleetUpkeepService,
    private readonly contracts: FleetContractsService,
  ) {}

  /** What the forms offer: branches, tax codes and, for who records expenses, the accounts. */
  @Get('options')
  @RequireAnyPermission(
    'fleet.vehicles.view',
    'fleet.rentals.view',
    'fleet.trips.view',
    'fleet.invoice',
    'fleet.collect',
  )
  @BranchScoped()
  options(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    const books = AuthzService.allows(req.grants!, 'accounting.journal.post');
    return inTenant(this.prisma, req, async (tx) => {
      const tenant = await tx.tenant.findUniqueOrThrow({
        where: { id: req.auth!.tenantId! },
        select: { baseCurrency: true, vatNumber: true },
      });
      const [branches, taxCodes, accounts] = await Promise.all([
        tx.branch.findMany({
          where: {
            isActive: true,
            ...(scope.kind === 'company' ? {} : { id: { in: [...scope.ids] } }),
          },
          select: { id: true, nameAr: true },
          orderBy: { code: 'asc' },
        }),
        tx.taxCode.findMany({
          where: { isActive: true },
          select: { id: true, nameAr: true, rate: true, category: true },
          orderBy: { code: 'asc' },
        }),
        books
          ? tx.account.findMany({
              where: {
                isActive: true,
                isPostable: true,
                controlKind: null,
                type: { in: ['asset', 'expense'] },
                OR: [{ currency: null }, { currency: tenant.baseCurrency }],
              },
              select: { id: true, code: true, nameAr: true, type: true },
              orderBy: { code: 'asc' },
            })
          : [],
      ]);
      // The same rule as the other apps: with a VAT number the standard rate, without one none.
      const zero = taxCodes.filter((t) => t.rate.isZero());
      const usual = tenant.vatNumber
        ? taxCodes.find((t) => t.category === 'S' && !t.rate.isZero())
        : (zero.find((t) => t.category === 'O') ?? zero[0]);
      // Who takes money at a desk sees only the cash and bank accounts that desk may receive into.
      const desks = [];
      for (const b of branches) {
        const receiving = AuthzService.allows(req.grants!, 'fleet.collect', b.id)
          ? (await receivingAccounts(tx, deskScope(b.id)))
              .filter((a) => a.isActive && (!a.currency || a.currency === tenant.baseCurrency))
              .map((a) => ({ id: a.id, code: a.code, nameAr: a.nameAr }))
          : [];
        desks.push({ ...b, accounts: receiving });
      }
      return {
        saleTaxId: usual?.id ?? null,
        currency: tenant.baseCurrency,
        branches: desks,
        taxCodes: taxCodes.map((t) => ({ ...t, rate: t.rate.toFixed() })),
        accounts,
      };
    });
  }

  @Get('vehicles')
  @RequirePermission('fleet.vehicles.view')
  @BranchScoped()
  vehicles(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.registry.vehicles(tx, ctxOf(req), scope));
  }

  @Post('vehicles')
  @HttpCode(201)
  @RequirePermission('fleet.vehicles.manage')
  @BranchScoped()
  createVehicle(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(VehicleBody)) body: z.infer<typeof VehicleBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.registry.createVehicle(tx, ctxOf(req), scope, body),
    );
  }

  @Patch('vehicles/:id')
  @RequirePermission('fleet.vehicles.manage')
  @BranchScoped()
  async updateVehicle(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(VehiclePatch)) body: z.infer<typeof VehiclePatch>,
  ) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) =>
      this.registry.updateVehicle(tx, ctxOf(req), scope, id, body),
    );
    return { id };
  }

  @Get('drivers')
  @RequirePermission('fleet.vehicles.view')
  @BranchScoped()
  drivers(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.registry.drivers(tx, scope));
  }

  @Post('drivers')
  @HttpCode(201)
  @RequirePermission('fleet.vehicles.manage')
  @BranchScoped()
  createDriver(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(DriverBody)) body: z.infer<typeof DriverBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.registry.createDriver(tx, ctxOf(req), scope, body),
    );
  }

  @Patch('drivers/:id')
  @RequirePermission('fleet.vehicles.manage')
  @BranchScoped()
  async updateDriver(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(DriverPatch)) body: z.infer<typeof DriverPatch>,
  ) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) =>
      this.registry.updateDriver(tx, ctxOf(req), scope, id, body),
    );
    return { id };
  }

  @Get('trips')
  @RequirePermission('fleet.trips.view')
  @BranchScoped()
  list(@Req() req: AuthzRequest, @Query(new ZodPipe(TripQuery)) q: z.infer<typeof TripQuery>) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.trips.list(tx, scope, q));
  }

  @Post('trips')
  @HttpCode(201)
  @RequirePermission('fleet.trips.manage')
  @BranchScoped()
  create(@Req() req: AuthzRequest, @Body(new ZodPipe(TripBody)) body: z.infer<typeof TripBody>) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.trips.create(tx, ctxOf(req), scope, body));
  }

  @Patch('trips/:id')
  @RequirePermission('fleet.trips.manage')
  @BranchScoped()
  async update(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(TripPatch)) body: z.infer<typeof TripPatch>,
  ) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) => this.trips.update(tx, ctxOf(req), scope, id, body));
    return { id };
  }

  @Post('trips/:id/status')
  @HttpCode(200)
  @RequirePermission('fleet.trips.manage')
  @BranchScoped()
  async move(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(MoveBody)) body: z.infer<typeof MoveBody>,
  ) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) => this.trips.move(tx, ctxOf(req), scope, id, body));
    return { id };
  }

  @Post('trips/invoice')
  @HttpCode(201)
  @RequirePermission('fleet.invoice')
  @BranchScoped()
  invoice(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(InvoiceBody)) body: z.infer<typeof InvoiceBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.trips.invoice(tx, ctxOf(req), scope, body));
  }

  @Get('trips/:id')
  @RequirePermission('fleet.trips.view')
  @BranchScoped()
  one(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.trips.one(tx, scope, id));
  }

  @Post('trips/:id/proof')
  @HttpCode(200)
  @RequirePermission('fleet.trips.manage')
  @BranchScoped()
  async proof(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ProofBody)) body: z.infer<typeof ProofBody>,
  ) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) => this.trips.proof(tx, ctxOf(req), scope, id, body));
    return { id };
  }

  @Get('contracts')
  @RequirePermission('fleet.trips.view')
  @BranchScoped()
  contractList(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.contracts.list(tx, ctxOf(req), scope));
  }

  @Post('contracts')
  @HttpCode(201)
  @RequirePermission('fleet.trips.manage')
  @BranchScoped()
  createContract(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(ContractBody)) body: z.infer<typeof ContractBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.contracts.create(tx, ctxOf(req), scope, body));
  }

  @Patch('contracts/:id')
  @RequirePermission('fleet.trips.manage')
  @BranchScoped()
  async updateContract(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ContractPatch)) body: z.infer<typeof ContractPatch>,
  ) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) =>
      this.contracts.update(tx, ctxOf(req), scope, id, body),
    );
    return { id };
  }

  @Post('contracts/:id/invoice')
  @HttpCode(201)
  @RequirePermission('fleet.invoice')
  @BranchScoped()
  billMonth(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(BillMonthBody)) body: z.infer<typeof BillMonthBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.contracts.bill(tx, ctxOf(req), scope, id, body.month),
    );
  }

  @Get('vehicles/:id/expenses')
  @RequirePermission('fleet.reports.view')
  @BranchScoped()
  expenseList(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.expenses.list(tx, scope, id));
  }

  /** Writes a journal entry, so it needs the accounting permissions themselves. */
  @Post('vehicles/:id/expenses')
  @HttpCode(201)
  @RequirePermission('accounting.journal.post')
  record(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ExpenseBodyFleet)) body: z.infer<typeof ExpenseBodyFleet>,
  ) {
    // A company without accounting keeps no books to write this into.
    if (!req.access!.modules.has('accounting')) {
      throw new ForbiddenException({ code: 'MODULE_DISABLED', module: 'accounting' });
    }
    return inTenant(this.prisma, req, (tx) =>
      this.expenses.record(tx, ctxOf(req), req.grants!, COMPANY_SCOPE, id, body),
    );
  }

  @Get('rentals')
  @RequirePermission('fleet.rentals.view')
  @BranchScoped()
  rentalList(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(RentalQuery)) q: z.infer<typeof RentalQuery>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.rentals.list(tx, scope, q));
  }

  @Get('rentals/availability')
  @RequirePermission('fleet.rentals.manage')
  @BranchScoped()
  availability(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(PeriodQuery)) q: z.infer<typeof PeriodQuery>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.rentals.availability(tx, ctxOf(req), scope, q));
  }

  @Get('rentals/:id')
  @RequirePermission('fleet.rentals.view')
  @BranchScoped()
  rental(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    const fullIds = scopeFor(req.grants!, 'fleet.rentals.manage');
    return inTenant(this.prisma, req, (tx) => this.rentals.get(tx, ctxOf(req), scope, id, fullIds));
  }

  @Post('rentals')
  @HttpCode(201)
  @RequirePermission('fleet.rentals.manage')
  @BranchScoped()
  book(@Req() req: AuthzRequest, @Body(new ZodPipe(RentalBody)) body: z.infer<typeof RentalBody>) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.rentals.create(tx, ctxOf(req), scope, body));
  }

  @Patch('rentals/:id')
  @RequirePermission('fleet.rentals.manage')
  @BranchScoped()
  async change(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(RentalPatch)) body: z.infer<typeof RentalPatch>,
  ) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) => this.rentals.change(tx, ctxOf(req), scope, id, body));
    return { id };
  }

  @Post('rentals/:id/hand-over')
  @HttpCode(200)
  @RequirePermission('fleet.rentals.manage')
  @BranchScoped()
  async handOver(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(HandOverBody)) body: z.infer<typeof HandOverBody>,
  ) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) =>
      this.rentals.handOver(tx, ctxOf(req), scope, id, body),
    );
    return { id };
  }

  @Post('rentals/:id/cancel')
  @HttpCode(200)
  @RequirePermission('fleet.rentals.manage')
  @BranchScoped()
  async cancelRental(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) => this.rentals.cancel(tx, ctxOf(req), scope, id));
    return { id };
  }

  @Post('rentals/:id/charges')
  @HttpCode(201)
  @RequirePermission('fleet.rentals.manage')
  @BranchScoped()
  addCharge(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ChargeBody)) body: z.infer<typeof ChargeBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.rentals.addCharge(tx, ctxOf(req), scope, id, body),
    );
  }

  @Post('rentals/:id/charges/:chargeId/void')
  @HttpCode(200)
  @RequirePermission('fleet.rentals.manage')
  @BranchScoped()
  async voidCharge(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('chargeId', new ParseUUIDPipe()) chargeId: string,
  ) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) =>
      this.rentals.voidCharge(tx, ctxOf(req), scope, id, chargeId),
    );
    return { id };
  }

  @Get('rentals/:id/quote')
  @RequirePermission('fleet.collect')
  @BranchScoped()
  quote(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query(new ZodPipe(QuoteQuery)) q: z.infer<typeof QuoteQuery>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.rentals.quote(tx, ctxOf(req), scope, id, q));
  }

  @Post('rentals/:id/return')
  @HttpCode(200)
  @RequirePermission('fleet.collect')
  @BranchScoped()
  returnCar(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ReturnBody)) body: z.infer<typeof ReturnBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.rentals.returnCar(tx, ctxOf(req), scope, id, body),
    );
  }

  @Post('rentals/:id/payments')
  @HttpCode(201)
  @RequirePermission('fleet.collect')
  @BranchScoped()
  pay(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(MoneyBody)) body: z.infer<typeof MoneyBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.rentals.takePayment(tx, ctxOf(req), scope, id, body),
    );
  }

  @Post('rentals/:id/payments/:receiptId/refund')
  @HttpCode(201)
  @RequirePermission('fleet.collect')
  @BranchScoped()
  refund(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('receiptId', new ParseUUIDPipe()) receiptId: string,
    @Body(new ZodPipe(MoneyBody)) body: z.infer<typeof MoneyBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.rentals.refundPayment(tx, ctxOf(req), scope, id, receiptId, body),
    );
  }

  @Post('rentals/:id/collect')
  @HttpCode(201)
  @RequirePermission('fleet.collect')
  @BranchScoped()
  collect(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CollectBody)) body: z.infer<typeof CollectBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.rentals.collect(tx, ctxOf(req), scope, id, body),
    );
  }

  @Post('rentals/:id/fines')
  @HttpCode(201)
  @RequirePermission('fleet.collect')
  @BranchScoped()
  fine(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(FineBody)) body: z.infer<typeof FineBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.rentals.fine(tx, ctxOf(req), scope, id, body));
  }

  /** The company's own clauses, printed on every contract. */
  @Get('rental-terms')
  @RequirePermission('fleet.rentals.view')
  @BranchShared()
  terms(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, (tx) => this.rentals.terms(tx));
  }

  @Post('rental-terms')
  @HttpCode(200)
  @RequirePermission('fleet.rentals.manage')
  async saveTerms(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(TermsBody)) body: z.infer<typeof TermsBody>,
  ) {
    await inTenant(this.prisma, req, (tx) =>
      this.rentals.saveTerms(tx, ctxOf(req), body.rentalTerms),
    );
    return body;
  }

  @Get('vehicles/:id/upkeep')
  @RequirePermission('fleet.vehicles.view')
  @BranchScoped()
  upkeepOf(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.upkeep.get(tx, ctxOf(req), scope, id));
  }

  @Post('vehicles/:id/service-plans')
  @HttpCode(201)
  @RequirePermission('fleet.vehicles.manage')
  @BranchScoped()
  addPlan(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(PlanBody)) body: z.infer<typeof PlanBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.upkeep.addPlan(tx, ctxOf(req), scope, id, body));
  }

  @Post('service-plans/:planId/done')
  @HttpCode(200)
  @RequirePermission('fleet.vehicles.manage')
  @BranchScoped()
  async planDone(
    @Req() req: AuthzRequest,
    @Param('planId', new ParseUUIDPipe()) planId: string,
    @Body(new ZodPipe(DoneBody)) body: z.infer<typeof DoneBody>,
  ) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) => this.upkeep.done(tx, ctxOf(req), scope, planId, body));
    return { id: planId };
  }

  @Post('service-plans/:planId/stop')
  @HttpCode(200)
  @RequirePermission('fleet.vehicles.manage')
  @BranchScoped()
  async stopPlan(@Req() req: AuthzRequest, @Param('planId', new ParseUUIDPipe()) planId: string) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) => this.upkeep.stopPlan(tx, ctxOf(req), scope, planId));
    return { id: planId };
  }

  @Post('vehicles/:id/blocks')
  @HttpCode(201)
  @RequirePermission('fleet.vehicles.manage')
  @BranchScoped()
  addBlock(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(BlockBody)) body: z.infer<typeof BlockBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.upkeep.addBlock(tx, ctxOf(req), scope, id, body),
    );
  }

  @Post('blocks/:blockId/cancel')
  @HttpCode(200)
  @RequirePermission('fleet.vehicles.manage')
  @BranchScoped()
  async cancelBlock(
    @Req() req: AuthzRequest,
    @Param('blockId', new ParseUUIDPipe()) blockId: string,
  ) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) =>
      this.upkeep.cancelBlock(tx, ctxOf(req), scope, blockId),
    );
    return { id: blockId };
  }

  @Get('report')
  @RequirePermission('fleet.reports.view')
  @BranchScoped()
  report(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ReportQuery)) q: z.infer<typeof ReportQuery>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.expenses.report(tx, scope, q.from, q.to));
  }
}
