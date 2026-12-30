import {
  Body,
  Controller,
  Delete,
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
import { SessionGuard } from '../auth/session.guard.js';
import { BranchScoped, BranchShared, branchScope, scopeFor } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireAnyPermission,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { ctxOf, inTenant, text, uuid } from '../restaurant/common.js';
import { BillsService } from './bills.service.js';
import { PortalService } from './portal.service.js';
import { propertyIncome } from './income.js';
import { LeasesService } from './leases.service.js';
import { OwnersService } from './owners.service.js';
import { PropertiesService } from './properties.service.js';
import { RequestsService } from './requests.service.js';
import { UnitSalesService } from './unit-sales.service.js';

const money = z.string().regex(/^\d{1,12}(\.\d{1,4})?$/);
const percent = z
  .string()
  .regex(/^\d{1,3}(\.\d{1,2})?$/)
  .refine((v) => Number(v) <= 100);
const positive = money.refine((v) => Number(v) > 0);

const Owner = {
  name: text(160),
  phone: text(40).nullable().optional(),
  notes: text(500).nullable().optional(),
};
const OwnerBody = z.strictObject(Owner);
const OwnerPatch = z.strictObject(Owner).partial();
const Property = {
  name: text(160),
  address: text(300).nullable().optional(),
  ownerId: uuid.nullable().optional(),
  feePercent: percent.optional(),
};
const PropertyBody = z.strictObject({ ...Property, branchId: uuid });
const PropertyPatch = z.strictObject({ ...Property, isActive: z.boolean() }).partial();
const Unit = {
  code: text(30),
  kind: z.enum(['residential', 'commercial', 'other']),
  floor: text(20).nullable().optional(),
  area: z
    .string()
    .regex(/^\d{1,8}(\.\d{1,2})?$/)
    .nullable()
    .optional(),
  defaultRent: money.nullable().optional(),
};
const UnitBody = z.strictObject(Unit);
const UnitPatch = z.strictObject({ ...Unit, isActive: z.boolean() }).partial();
const LeaseBody = z.strictObject({
  unitId: uuid,
  customerId: uuid,
  startDate: DateOnly,
  months: z.number().int().min(1).max(600),
  frequencyMonths: z.union([z.literal(1), z.literal(3), z.literal(6), z.literal(12)]),
  amount: positive,
  escalationPercent: percent.optional(),
  deposit: money.optional(),
  taxCodeId: uuid,
  externalNo: text(60).nullable().optional(),
  notes: text(500).nullable().optional(),
});
const RenewBody = LeaseBody.omit({ unitId: true, customerId: true });
const LeasePatch = z
  .strictObject({
    externalNo: text(60).nullable(),
    notes: text(500).nullable(),
    deposit: money,
    taxCodeId: uuid,
  })
  .partial();
const RepriceBody = z.strictObject({ from: DateOnly, amount: positive });
const TermsBody = z.strictObject({ contractTerms: text(6000).nullable() });
const BulkBody = z.strictObject({
  prefix: z.string().trim().max(20),
  start: z.number().int().min(0).max(99999),
  count: z.number().int().min(1).max(200),
  kind: z.enum(['residential', 'commercial', 'other']),
  floor: text(20).nullable().optional(),
  area: z
    .string()
    .regex(/^\d{1,8}(\.\d{1,2})?$/)
    .nullable()
    .optional(),
  defaultRent: money.nullable().optional(),
});
const RequestBody = z.strictObject({
  unitId: uuid,
  title: text(160),
  details: text(1000).nullable().optional(),
  date: DateOnly.optional(),
});
const RequestQuery = z.strictObject({ status: z.enum(['open', 'done', 'cancelled']).optional() });
const DoneBody = z.strictObject({
  requestId: uuid,
  date: DateOnly.optional(),
  cost: positive.optional(),
  accountId: uuid.optional(),
  expenseAccountId: uuid.optional(),
  taxCodeId: uuid.optional(),
  recharge: positive.optional(),
});
const SplitShape = {
  propertyId: uuid,
  date: DateOnly.optional(),
  total: positive,
  unitId: uuid.optional(),
  method: z.enum(['equal', 'area']).optional(),
  occupiedOnly: z.boolean().optional(),
};
const SplitBody = z.strictObject(SplitShape);
const BillBody = z.strictObject({
  ...SplitShape,
  requestId: uuid,
  kind: z.enum(['water', 'electricity', 'service']),
  dueDate: DateOnly,
  note: text(100).nullable().optional(),
  accountId: uuid.optional(),
  expenseAccountId: uuid.optional(),
  taxCodeId: uuid.optional(),
});
const ListQuery = z.strictObject({
  status: z.enum(['active', 'ended']).optional(),
  endingWithin: z.coerce.number().int().min(0).max(365).optional(),
});
const DueQuery = z.strictObject({ days: z.coerce.number().int().min(0).max(365).default(30) });
const IncomeQuery = z.strictObject({ from: DateOnly.optional(), to: DateOnly.optional() });
const EndBody = z.strictObject({
  date: DateOnly,
  prorate: z.boolean().optional(),
  fee: money.optional(),
  refundAccountId: uuid.optional(),
});
const EndPreviewQuery = z.strictObject({
  date: DateOnly,
  prorate: z.enum(['true', 'false']).default('false'),
});
const CollectBody = z.strictObject({
  requestId: uuid,
  accountId: uuid,
  amount: positive,
  date: DateOnly.optional(),
});
const DepositBody = z.strictObject({
  requestId: uuid,
  kind: z.enum(['receive', 'refund', 'deduct']),
  amount: positive,
  accountId: uuid.optional(),
  date: DateOnly.optional(),
});

const StatementQuery = z.strictObject({
  branchId: uuid,
  from: DateOnly.optional(),
  to: DateOnly.optional(),
});
const Money = {
  requestId: uuid,
  branchId: uuid,
  accountId: uuid,
  date: DateOnly.optional(),
  note: text(300).nullable().optional(),
};
const PayBody = z.strictObject({ ...Money, amount: positive });
const FeeBody = z.strictObject({ ...Money, taxCodeId: uuid, expectedFee: positive });

const SaleBody = z.strictObject({
  unitId: uuid,
  customerId: uuid,
  date: DateOnly.optional(),
  price: positive,
  downPayment: money.optional(),
  count: z.number().int().min(0).max(600),
  frequencyMonths: z.union([z.literal(1), z.literal(3), z.literal(6), z.literal(12)]),
  firstDue: DateOnly.optional(),
  taxCodeId: uuid,
  externalNo: text(60).nullable().optional(),
  notes: text(500).nullable().optional(),
});

@Controller('realestate')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('real_estate')
export class RealEstateController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly properties: PropertiesService,
    private readonly leases: LeasesService,
    private readonly ownerMoney: OwnersService,
    private readonly unitSales: UnitSalesService,
    private readonly requests: RequestsService,
    private readonly bills: BillsService,
    private readonly portal: PortalService,
  ) {}

  @Get('options')
  @RequireAnyPermission(
    'realestate.properties.view',
    'realestate.collect',
    'realestate.payouts',
    'realestate.sales.manage',
    'realestate.leases.manage',
  )
  @BranchScoped()
  options(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.leases.options(tx, scope));
  }

  @Get('owners')
  @RequireAnyPermission('realestate.properties.view', 'realestate.leases.view')
  @BranchShared()
  owners(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, (tx) => this.properties.owners(tx));
  }

  @Post('owners')
  @HttpCode(201)
  @RequirePermission('realestate.properties.manage')
  createOwner(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(OwnerBody)) body: z.infer<typeof OwnerBody>,
  ) {
    return inTenant(this.prisma, req, (tx) => this.properties.createOwner(tx, ctxOf(req), body));
  }

  @Patch('owners/:id')
  @RequirePermission('realestate.properties.manage')
  async updateOwner(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(OwnerPatch)) body: z.infer<typeof OwnerPatch>,
  ) {
    await inTenant(this.prisma, req, (tx) => this.properties.updateOwner(tx, ctxOf(req), id, body));
    return { id };
  }

  @Get('owners/:id/statement')
  @RequirePermission('realestate.leases.view')
  @BranchScoped()
  statement(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query(new ZodPipe(StatementQuery)) q: z.infer<typeof StatementQuery>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.ownerMoney.statement(tx, ctxOf(req), scope, id, q),
    );
  }

  @Post('owners/:id/payout')
  @HttpCode(201)
  @RequirePermission('realestate.payouts')
  @BranchScoped()
  payout(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(PayBody)) body: z.infer<typeof PayBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.ownerMoney.pay(tx, ctxOf(req), scope, id, 'payout', body),
    );
  }

  @Post('owners/:id/expense')
  @HttpCode(201)
  @RequirePermission('realestate.payouts')
  @BranchScoped()
  expense(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(PayBody)) body: z.infer<typeof PayBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.ownerMoney.pay(tx, ctxOf(req), scope, id, 'expense', body),
    );
  }

  @Post('owners/:id/fee')
  @HttpCode(201)
  @RequirePermission('realestate.payouts')
  @BranchScoped()
  fee(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(FeeBody)) body: z.infer<typeof FeeBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.ownerMoney.chargeFee(tx, ctxOf(req), scope, id, body),
    );
  }

  @Post('owner-moves/:id/reverse')
  @HttpCode(200)
  @RequirePermission('realestate.payouts')
  @BranchScoped()
  async reverseMove(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) =>
      this.ownerMoney.reverseMove(tx, ctxOf(req), scope, id),
    );
    return { id };
  }

  @Get('properties')
  @RequirePermission('realestate.properties.view')
  @BranchScoped()
  list(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.properties.list(tx, ctxOf(req), scope));
  }

  @Post('properties')
  @HttpCode(201)
  @RequirePermission('realestate.properties.manage')
  @BranchScoped()
  create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(PropertyBody)) body: z.infer<typeof PropertyBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.properties.createProperty(tx, ctxOf(req), scope, body),
    );
  }

  @Patch('properties/:id')
  @RequirePermission('realestate.properties.manage')
  @BranchScoped()
  async update(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(PropertyPatch)) body: z.infer<typeof PropertyPatch>,
  ) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) =>
      this.properties.updateProperty(tx, ctxOf(req), scope, id, body),
    );
    return { id };
  }

  @Post('properties/:id/units')
  @HttpCode(201)
  @RequirePermission('realestate.properties.manage')
  @BranchScoped()
  createUnit(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(UnitBody)) body: z.infer<typeof UnitBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.properties.createUnit(tx, ctxOf(req), scope, id, body),
    );
  }

  @Patch('units/:id')
  @RequirePermission('realestate.properties.manage')
  @BranchScoped()
  async updateUnit(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(UnitPatch)) body: z.infer<typeof UnitPatch>,
  ) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) =>
      this.properties.updateUnit(tx, ctxOf(req), scope, id, body),
    );
    return { id };
  }

  @Get('requests')
  @RequirePermission('realestate.leases.view')
  @BranchScoped()
  requestList(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(RequestQuery)) q: z.infer<typeof RequestQuery>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.requests.list(tx, scope, q.status));
  }

  @Get('requests/accounts')
  @RequirePermission('realestate.leases.manage')
  @BranchShared()
  requestAccounts(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, (tx) => this.requests.expenseAccounts(tx));
  }

  @Post('requests')
  @HttpCode(201)
  @RequirePermission('realestate.leases.manage')
  @BranchScoped()
  createRequest(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(RequestBody)) body: z.infer<typeof RequestBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.requests.create(tx, ctxOf(req), scope, body));
  }

  @Post('requests/:id/done')
  @HttpCode(200)
  @RequirePermission('realestate.leases.manage')
  @BranchScoped()
  closeRequest(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(DoneBody)) body: z.infer<typeof DoneBody>,
  ) {
    const scope = branchScope(req);
    const payouts = scopeFor(req.grants!, 'realestate.payouts');
    return inTenant(this.prisma, req, (tx) =>
      this.requests.done(tx, ctxOf(req), scope, req.grants!, payouts, id, body),
    );
  }

  @Post('requests/:id/cancel')
  @HttpCode(200)
  @RequirePermission('realestate.leases.manage')
  @BranchScoped()
  cancelRequest(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.requests.cancel(tx, ctxOf(req), scope, id));
  }

  @Get('bills')
  @RequirePermission('realestate.leases.view')
  @BranchScoped()
  billList(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.bills.list(tx, scope));
  }

  @Post('bills/preview')
  @HttpCode(200)
  @RequirePermission('realestate.leases.manage')
  @BranchScoped()
  previewBill(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SplitBody)) body: z.infer<typeof SplitBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.bills.preview(tx, ctxOf(req), scope, body));
  }

  @Post('bills')
  @HttpCode(201)
  @RequirePermission('realestate.leases.manage')
  @BranchScoped()
  createBill(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(BillBody)) body: z.infer<typeof BillBody>,
  ) {
    const scope = branchScope(req);
    const payouts = scopeFor(req.grants!, 'realestate.payouts');
    return inTenant(this.prisma, req, (tx) =>
      this.bills.create(tx, ctxOf(req), scope, req.grants!, payouts, body),
    );
  }

  @Post('bills/:id/cancel')
  @HttpCode(200)
  @RequirePermission('realestate.leases.manage')
  @BranchScoped()
  cancelBill(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    const payouts = scopeFor(req.grants!, 'realestate.payouts');
    return inTenant(this.prisma, req, (tx) =>
      this.bills.cancel(tx, ctxOf(req), scope, payouts, id),
    );
  }

  @Get('leases')
  @RequirePermission('realestate.leases.view')
  @BranchScoped()
  leaseList(@Req() req: AuthzRequest, @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.leases.list(tx, ctxOf(req), scope, q.status, q.endingWithin),
    );
  }

  @Get('leases/:id/portal')
  @RequirePermission('realestate.leases.view')
  @BranchScoped()
  portalStatus(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.portal.status(tx, scope, id));
  }

  @Post('leases/:id/portal')
  @HttpCode(201)
  @RequirePermission('realestate.leases.manage')
  @BranchScoped()
  createPortalLink(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.portal.create(tx, ctxOf(req), scope, id));
  }

  @Delete('leases/:id/portal')
  @HttpCode(204)
  @RequirePermission('realestate.leases.manage')
  @BranchScoped()
  async revokePortalLink(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) => this.portal.revoke(tx, ctxOf(req), scope, id));
  }

  @Get('leases/:id')
  @RequirePermission('realestate.leases.view')
  @BranchScoped()
  lease(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.leases.get(tx, scope, id));
  }

  @Post('leases')
  @HttpCode(201)
  @RequirePermission('realestate.leases.manage')
  @BranchScoped()
  createLease(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(LeaseBody)) body: z.infer<typeof LeaseBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.leases.create(tx, ctxOf(req), scope, body));
  }

  @Post('leases/:id/renew')
  @HttpCode(201)
  @RequirePermission('realestate.leases.manage')
  @BranchScoped()
  renew(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(RenewBody)) body: z.infer<typeof RenewBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.leases.renew(tx, ctxOf(req), scope, id, body));
  }

  @Post('leases/:id/cancel')
  @HttpCode(200)
  @RequirePermission('realestate.leases.manage')
  @BranchScoped()
  cancel(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.leases.cancel(tx, ctxOf(req), scope, id));
  }

  @Patch('leases/:id')
  @RequirePermission('realestate.leases.manage')
  @BranchScoped()
  editLease(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(LeasePatch)) body: z.infer<typeof LeasePatch>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.leases.edit(tx, ctxOf(req), scope, id, body));
  }

  @Post('leases/:id/reprice')
  @HttpCode(200)
  @RequirePermission('realestate.leases.manage')
  @BranchScoped()
  reprice(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(RepriceBody)) body: z.infer<typeof RepriceBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.leases.reprice(tx, ctxOf(req), scope, id, body));
  }

  @Get('contract-terms')
  @RequirePermission('realestate.leases.view')
  @BranchShared()
  terms(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, (tx) => this.leases.terms(tx));
  }

  @Post('contract-terms')
  @HttpCode(200)
  @RequirePermission('realestate.leases.manage')
  saveTerms(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(TermsBody)) body: z.infer<typeof TermsBody>,
  ) {
    return inTenant(this.prisma, req, (tx) =>
      this.leases.saveTerms(tx, ctxOf(req), body.contractTerms),
    );
  }

  @Post('properties/:id/units/bulk')
  @HttpCode(201)
  @RequirePermission('realestate.properties.manage')
  @BranchScoped()
  createUnits(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(BulkBody)) body: z.infer<typeof BulkBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.properties.createUnits(tx, ctxOf(req), scope, id, body),
    );
  }

  @Post('leases/:id/end')
  @HttpCode(200)
  @RequirePermission('realestate.leases.manage')
  @BranchScoped()
  end(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(EndBody)) body: z.infer<typeof EndBody>,
  ) {
    const scope = branchScope(req);
    const collects = scopeFor(req.grants!, 'realestate.collect');
    return inTenant(this.prisma, req, (tx) =>
      this.leases.end(tx, ctxOf(req), scope, id, body, collects),
    );
  }

  @Get('leases/:id/end-preview')
  @RequirePermission('realestate.leases.manage')
  @BranchScoped()
  endPreview(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query(new ZodPipe(EndPreviewQuery)) q: z.infer<typeof EndPreviewQuery>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.leases.endPreview(tx, scope, id, { date: q.date, prorate: q.prorate === 'true' }),
    );
  }

  @Post('leases/:id/deposit')
  @HttpCode(201)
  @RequirePermission('realestate.collect')
  @BranchScoped()
  deposit(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(DepositBody)) body: z.infer<typeof DepositBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.leases.deposit(tx, ctxOf(req), scope, id, body));
  }

  @Get('due')
  @RequireAnyPermission('realestate.leases.view', 'realestate.sales.view')
  @BranchScoped()
  due(@Req() req: AuthzRequest, @Query(new ZodPipe(DueQuery)) q: z.infer<typeof DueQuery>) {
    // Each half is shown for the branches its own right covers, if any.
    const rentScope = scopeFor(req.grants!, 'realestate.leases.view');
    const saleScope = scopeFor(req.grants!, 'realestate.sales.view');
    return inTenant(this.prisma, req, async (tx) => {
      const rents = await this.leases.due(tx, ctxOf(req), rentScope, q.days);
      const sales = await this.unitSales.due(tx, ctxOf(req), saleScope, q.days);
      return [...rents, ...sales].sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    });
  }

  @Get('income')
  @RequireAnyPermission('realestate.leases.view', 'realestate.sales.view')
  @BranchScoped()
  income(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(IncomeQuery)) q: z.infer<typeof IncomeQuery>,
  ) {
    const rentScope = scopeFor(req.grants!, 'realestate.leases.view');
    const saleScope = scopeFor(req.grants!, 'realestate.sales.view');
    return inTenant(this.prisma, req, (tx) => propertyIncome(tx, rentScope, saleScope, q));
  }

  @Get('sales')
  @RequirePermission('realestate.sales.view')
  @BranchScoped()
  saleList(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.unitSales.list(tx, scope));
  }

  @Get('sales/:id')
  @RequirePermission('realestate.sales.view')
  @BranchScoped()
  sale(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.unitSales.get(tx, scope, id));
  }

  @Post('sales')
  @HttpCode(201)
  @RequirePermission('realestate.sales.manage')
  @BranchScoped()
  createSale(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SaleBody)) body: z.infer<typeof SaleBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.unitSales.create(tx, ctxOf(req), scope, body));
  }

  @Post('installments/:id/invoice')
  @HttpCode(200)
  @RequirePermission('realestate.collect')
  @BranchScoped()
  invoice(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.leases.invoiceOne(tx, ctxOf(req), scope, id));
  }

  @Post('installments/:id/collect')
  @HttpCode(201)
  @RequirePermission('realestate.collect')
  @BranchScoped()
  collect(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CollectBody)) body: z.infer<typeof CollectBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, async (tx) => {
      const row = await tx.installment.findUnique({ where: { id }, select: { source: true } });
      return row?.source === 'sale'
        ? this.unitSales.collect(tx, ctxOf(req), scope, id, body)
        : this.leases.collect(tx, ctxOf(req), scope, id, body);
    });
  }

  @Post('collections/:id/reverse')
  @HttpCode(200)
  @RequirePermission('realestate.collect')
  @BranchScoped()
  async reverse(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) =>
      this.leases.reverseCollection(tx, ctxOf(req), scope, id),
    );
    return { id };
  }
}
