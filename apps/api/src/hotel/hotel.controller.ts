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
  Put,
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
import { BookingRequestsService } from './requests.service.js';
import { GroupsService } from './groups.service.js';
import { StayMoneyService } from './money.service.js';
import { HotelReportsService } from './reports.service.js';
import { ReservationsService } from './reservations.service.js';
import { RoomsService } from './rooms.service.js';

const money = z.string().regex(/^\d{1,12}(\.\d{1,4})?$/);
const positive = money.refine((v) => Number(v) > 0);
const percent = z
  .string()
  .regex(/^\d{1,3}(\.\d{1,2})?$/)
  .refine((v) => Number(v) <= 100);
const count = z.number().int().min(0).max(20);

const Type = {
  name: text(80),
  nightlyPrice: positive,
  weekendPrice: positive.nullable().optional(),
  monthlyPrice: positive.nullable().optional(),
  maxGuests: z.number().int().min(1).max(20).optional(),
};
const TypeBody = z.strictObject(Type);
const TypePatch = z.strictObject({ ...Type, isActive: z.boolean() }).partial();
const Room = { typeId: uuid, number: text(20), floor: text(20).nullable().optional() };
const RoomBody = z.strictObject({ ...Room, branchId: uuid });
const RoomPatch = z.strictObject({ ...Room, isActive: z.boolean() }).partial();
const StateBody = z.strictObject({ state: z.enum(['clean', 'dirty', 'out_of_order']) });
const AssignBody = z.strictObject({
  roomIds: z.array(uuid).min(1).max(100),
  userId: uuid.nullable(),
});
const SettingsBody = z.strictObject({
  feePercent: percent,
  feeName: text(80).nullable().optional(),
  weekendDays: z.array(z.number().int().min(0).max(6)).max(6).optional(),
});
const SeasonBody = z.strictObject({
  typeId: uuid,
  name: text(80),
  from: DateOnly,
  to: DateOnly,
  price: positive,
  weekendPrice: positive.nullable().optional(),
});
const Reservation = {
  roomId: uuid,
  arrival: DateOnly,
  departure: DateOnly,
  nightlyRate: positive.optional(),
  /** Rented by the month at this price, instead of night by night. */
  monthlyRate: positive.optional(),
  adults: count.min(1).optional(),
  children: count.optional(),
  notes: text(500).nullable().optional(),
  taxCodeId: uuid.optional(),
};
const ReservationBody = z.strictObject({
  ...Reservation,
  customerId: uuid,
  taxCodeId: uuid,
  source: text(60).nullable().optional(),
});
const ReservationPatchBody = z.strictObject(Reservation).partial();
const ListQuery = z.strictObject({
  status: z.enum(['booked', 'checked_in', 'checked_out', 'cancelled', 'no_show']).optional(),
});
const PeriodQuery = z.strictObject({
  arrival: DateOnly,
  departure: DateOnly,
  except: uuid.optional(),
});
const RangeQuery = z.strictObject({ from: DateOnly, to: DateOnly });
const CheckInBody = z.strictObject({
  guests: z
    .array(
      z.strictObject({
        name: text(160),
        idType: z.enum(['national', 'residence', 'passport', 'gcc']),
        idNumber: text(40),
        nationality: text(60),
      }),
    )
    .min(1)
    .max(20),
});
const ChargeBody = z.strictObject({
  description: text(160),
  itemId: uuid.optional(),
  qty: z
    .string()
    .regex(/^\d{1,6}(\.\d{1,3})?$/)
    .refine((v) => Number(v) > 0),
  unitPrice: positive,
});
// What happens to the deposit of a booking that is cancelled; nothing held needs no body.
const GroupBody = z.strictObject({
  name: text(120),
  customerId: uuid,
  roomIds: z
    .array(uuid)
    .min(2)
    .max(50)
    .refine((v) => new Set(v).size === v.length),
  arrival: DateOnly,
  departure: DateOnly,
  taxCodeId: uuid,
  source: text(60).nullable().optional(),
  notes: text(500).nullable().optional(),
});
const GroupCheckoutBody = z.strictObject({
  total: money,
  amount: money,
  accountId: uuid.optional(),
  onAccount: z.boolean().optional(),
  leaveNow: z.boolean().optional(),
});
const CloseBody = z.strictObject({ fee: money.optional(), accountId: uuid.optional() }).optional();
const PaymentBody = z.strictObject({ requestId: uuid, accountId: uuid, amount: positive });
// A month of rent by name, so two clicks cannot bill two months.
const RentBody = z.strictObject({ from: DateOnly });
const DeclineBody = z.strictObject({ reason: z.string().trim().min(1).max(300) });
const WebBody = z.strictObject({ webBookings: z.boolean() });
const CollectBody = z.strictObject({ ...PaymentBody.shape, invoiceId: uuid.optional() });
const CheckoutBody = z.strictObject({
  departure: DateOnly,
  total: money,
  accountId: uuid.optional(),
  amount: money,
  onAccount: z.boolean().optional(),
});

/** Moving the deposit (keeping it or giving it back) takes the collect permission. */
function settlement(req: AuthzRequest, body: { fee?: string; accountId?: string }) {
  if (body.fee === undefined && !body.accountId) return undefined;
  // The service holds this to the reservation's own branch.
  return {
    fee: body.fee ?? '0',
    accountId: body.accountId,
    collect: scopeFor(req.grants!, 'hotel.collect'),
  };
}

@Controller('hotel')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('hotel')
export class HotelController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rooms: RoomsService,
    private readonly reservations: ReservationsService,
    private readonly money: StayMoneyService,
    private readonly reports: HotelReportsService,
    private readonly groups: GroupsService,
    private readonly requests: BookingRequestsService,
  ) {}

  @Get('options')
  @RequireAnyPermission('hotel.reservations.view', 'hotel.rooms.manage', 'hotel.collect')
  @BranchScoped()
  options(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.rooms.options(tx, scope));
  }

  @Get('board')
  @RequirePermission('hotel.rooms.view')
  @BranchScoped()
  board(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    const names = scopeFor(req.grants!, 'hotel.reservations.view');
    return inTenant(this.prisma, req, (tx) => this.rooms.board(tx, ctxOf(req), scope, names));
  }

  @Get('availability')
  @RequirePermission('hotel.reservations.view')
  @BranchScoped()
  availability(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(PeriodQuery)) q: z.infer<typeof PeriodQuery>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.rooms.available(tx, ctxOf(req), scope, q.arrival, q.departure, q.except),
    );
  }

  @Get('report')
  @RequirePermission('hotel.rooms.manage')
  @BranchScoped()
  report(@Req() req: AuthzRequest, @Query(new ZodPipe(RangeQuery)) q: z.infer<typeof RangeQuery>) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.reports.occupancy(tx, ctxOf(req), scope, q));
  }

  @Get('guests')
  @RequirePermission('hotel.reservations.manage')
  @BranchScoped()
  guests(@Req() req: AuthzRequest, @Query(new ZodPipe(RangeQuery)) q: z.infer<typeof RangeQuery>) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.reports.guests(tx, ctxOf(req), scope, q));
  }

  @Get('settings')
  @RequirePermission('hotel.rooms.view')
  @BranchShared()
  settings(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, (tx) => this.rooms.settings(tx));
  }

  @Put('settings')
  @RequirePermission('hotel.rooms.manage')
  async saveSettings(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SettingsBody)) body: z.infer<typeof SettingsBody>,
  ) {
    await inTenant(this.prisma, req, (tx) => this.rooms.saveSettings(tx, ctxOf(req), body));
    return { ok: true };
  }

  @Get('booking-requests')
  @RequirePermission('hotel.reservations.manage')
  @BranchShared()
  bookingRequests(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, (tx) => this.requests.list(tx));
  }

  @Get('booking-requests/settings')
  @RequireAnyPermission('hotel.reservations.view', 'hotel.rooms.manage')
  @BranchShared()
  bookingSettings(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, (tx) => this.requests.settings(tx, ctxOf(req).tenantId));
  }

  @Put('booking-requests/settings')
  @RequirePermission('hotel.rooms.manage')
  saveBookingSettings(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(WebBody)) body: z.infer<typeof WebBody>,
  ) {
    return inTenant(this.prisma, req, (tx) =>
      this.requests.saveSettings(tx, ctxOf(req), body.webBookings),
    );
  }

  /** The request becomes a booking of the room the desk chose, at the price the desk agreed. */
  @Post('booking-requests/:id/confirm')
  @HttpCode(201)
  @RequirePermission('hotel.reservations.manage')
  @BranchScoped()
  confirmRequest(
    @Req() req: AuthzRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(ReservationBody)) body: z.infer<typeof ReservationBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.requests.confirm(tx, ctxOf(req), scope, id, body),
    );
  }

  @Post('booking-requests/:id/decline')
  @HttpCode(200)
  @RequirePermission('hotel.reservations.manage')
  @BranchScoped()
  async declineRequest(
    @Req() req: AuthzRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(DeclineBody)) body: z.infer<typeof DeclineBody>,
  ) {
    await inTenant(this.prisma, req, (tx) =>
      this.requests.decline(tx, ctxOf(req), id, body.reason),
    );
    return { ok: true };
  }

  @Get('room-types')
  @RequirePermission('hotel.rooms.view')
  @BranchShared()
  types(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, (tx) => this.rooms.types(tx));
  }

  @Post('room-types')
  @HttpCode(201)
  @RequirePermission('hotel.rooms.manage')
  createType(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(TypeBody)) body: z.infer<typeof TypeBody>,
  ) {
    return inTenant(this.prisma, req, (tx) => this.rooms.createType(tx, ctxOf(req), body));
  }

  @Patch('room-types/:id')
  @RequirePermission('hotel.rooms.manage')
  async updateType(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(TypePatch)) body: z.infer<typeof TypePatch>,
  ) {
    await inTenant(this.prisma, req, (tx) => this.rooms.updateType(tx, ctxOf(req), id, body));
    return { id };
  }

  @Get('seasons')
  @RequirePermission('hotel.rooms.view')
  @BranchShared()
  seasons(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, (tx) => this.rooms.seasons(tx));
  }

  @Post('seasons')
  @HttpCode(201)
  @RequirePermission('hotel.rooms.manage')
  createSeason(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SeasonBody)) body: z.infer<typeof SeasonBody>,
  ) {
    return inTenant(this.prisma, req, (tx) => this.rooms.createSeason(tx, ctxOf(req), body));
  }

  @Delete('seasons/:id')
  @RequirePermission('hotel.rooms.manage')
  async removeSeason(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    await inTenant(this.prisma, req, (tx) => this.rooms.removeSeason(tx, ctxOf(req), id));
    return { id };
  }

  @Post('rooms')
  @HttpCode(201)
  @RequirePermission('hotel.rooms.manage')
  @BranchScoped()
  createRoom(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(RoomBody)) body: z.infer<typeof RoomBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.rooms.createRoom(tx, ctxOf(req), scope, body));
  }

  @Patch('rooms/:id')
  @RequirePermission('hotel.rooms.manage')
  @BranchScoped()
  async updateRoom(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(RoomPatch)) body: z.infer<typeof RoomPatch>,
  ) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) =>
      this.rooms.updateRoom(tx, ctxOf(req), scope, id, body),
    );
    return { id };
  }

  @Get('cleaners')
  @RequirePermission('hotel.housekeeping')
  @BranchShared()
  cleaners(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, (tx) => this.rooms.cleaners(tx, ctxOf(req)));
  }

  @Post('rooms/assign')
  @HttpCode(200)
  @RequirePermission('hotel.housekeeping')
  @BranchScoped()
  async assign(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(AssignBody)) body: z.infer<typeof AssignBody>,
  ) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) =>
      this.rooms.assign(tx, ctxOf(req), scope, body.roomIds, body.userId),
    );
    return { ok: true };
  }

  @Get('reservations/:id/items')
  @RequirePermission('hotel.reservations.manage')
  @BranchScoped()
  items(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.reservations.items(tx, scope, id));
  }

  @Post('rooms/:id/state')
  @HttpCode(200)
  @RequirePermission('hotel.housekeeping')
  @BranchScoped()
  async roomState(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(StateBody)) body: z.infer<typeof StateBody>,
  ) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) =>
      this.rooms.setState(tx, ctxOf(req), scope, id, body.state),
    );
    return { id };
  }

  @Get('groups')
  @RequirePermission('hotel.reservations.view')
  @BranchScoped()
  groupList(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.groups.list(tx, scope));
  }

  @Get('groups/:id')
  @RequirePermission('hotel.reservations.view')
  @BranchScoped()
  group(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.groups.get(tx, ctxOf(req), scope, id));
  }

  @Post('groups')
  @HttpCode(201)
  @RequirePermission('hotel.reservations.manage')
  @BranchScoped()
  createGroup(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(GroupBody)) body: z.infer<typeof GroupBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.groups.create(tx, ctxOf(req), scope, body));
  }

  @Post('groups/:id/check-out')
  @HttpCode(200)
  @RequirePermission('hotel.collect')
  @BranchScoped()
  checkOutGroup(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(GroupCheckoutBody)) body: z.infer<typeof GroupCheckoutBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.groups.checkout(tx, ctxOf(req), scope, id, body),
    );
  }

  @Post('reservations/:id/leave-group')
  @HttpCode(200)
  @RequirePermission('hotel.reservations.manage')
  @BranchScoped()
  async leaveGroup(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) => this.groups.leave(tx, ctxOf(req), scope, id));
    return { id };
  }

  @Get('reservations')
  @RequirePermission('hotel.reservations.view')
  @BranchScoped()
  list(@Req() req: AuthzRequest, @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.reservations.list(tx, scope, q.status));
  }

  @Get('reservations/:id')
  @RequirePermission('hotel.reservations.view')
  @BranchScoped()
  get(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    const fullIds = scopeFor(req.grants!, 'hotel.reservations.manage');
    return inTenant(this.prisma, req, (tx) =>
      this.reservations.get(tx, ctxOf(req), scope, id, fullIds),
    );
  }

  @Get('reservations/:id/statement')
  @RequirePermission('hotel.reservations.view')
  @BranchScoped()
  statement(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.reservations.statement(tx, ctxOf(req), scope, id),
    );
  }

  @Post('reservations')
  @HttpCode(201)
  @RequirePermission('hotel.reservations.manage')
  @BranchScoped()
  create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(ReservationBody)) body: z.infer<typeof ReservationBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.reservations.create(tx, ctxOf(req), scope, body),
    );
  }

  @Patch('reservations/:id')
  @RequirePermission('hotel.reservations.manage')
  @BranchScoped()
  async update(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ReservationPatchBody)) body: z.infer<typeof ReservationPatchBody>,
  ) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) =>
      this.reservations.update(tx, ctxOf(req), scope, id, body),
    );
    return { id };
  }

  @Post('reservations/:id/check-in')
  @HttpCode(200)
  @RequirePermission('hotel.reservations.manage')
  @BranchScoped()
  async checkIn(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CheckInBody)) body: z.infer<typeof CheckInBody>,
  ) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) =>
      this.reservations.checkIn(tx, ctxOf(req), scope, id, body.guests),
    );
    return { id };
  }

  @Post('reservations/:id/cancel')
  @HttpCode(200)
  @RequirePermission('hotel.reservations.manage')
  @BranchScoped()
  async cancel(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CloseBody)) body: z.infer<typeof CloseBody>,
  ) {
    const scope = branchScope(req);
    const settle = settlement(req, body ?? {});
    await inTenant(this.prisma, req, (tx) =>
      this.reservations.close(tx, ctxOf(req), scope, id, 'cancelled', settle),
    );
    return { id };
  }

  @Post('reservations/:id/no-show')
  @HttpCode(200)
  @RequirePermission('hotel.reservations.manage')
  @BranchScoped()
  async noShow(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CloseBody)) body: z.infer<typeof CloseBody>,
  ) {
    const scope = branchScope(req);
    const settle = settlement(req, body ?? {});
    await inTenant(this.prisma, req, (tx) =>
      this.reservations.close(tx, ctxOf(req), scope, id, 'no_show', settle),
    );
    return { id };
  }

  @Post('reservations/:id/charges')
  @HttpCode(201)
  @RequirePermission('hotel.reservations.manage')
  @BranchScoped()
  addCharge(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ChargeBody)) body: z.infer<typeof ChargeBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.reservations.addCharge(tx, ctxOf(req), scope, id, body),
    );
  }

  @Post('reservations/:id/charges/:chargeId/void')
  @HttpCode(200)
  @RequirePermission('hotel.reservations.manage')
  @BranchScoped()
  async voidCharge(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('chargeId', new ParseUUIDPipe()) chargeId: string,
  ) {
    const scope = branchScope(req);
    await inTenant(this.prisma, req, (tx) =>
      this.reservations.voidCharge(tx, ctxOf(req), scope, id, chargeId),
    );
    return { id };
  }

  @Post('reservations/:id/payments')
  @HttpCode(201)
  @RequirePermission('hotel.collect')
  @BranchScoped()
  pay(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(PaymentBody)) body: z.infer<typeof PaymentBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.money.takePayment(tx, ctxOf(req), scope, id, body),
    );
  }

  @Post('reservations/:id/payments/:receiptId/refund')
  @HttpCode(201)
  @RequirePermission('hotel.collect')
  @BranchScoped()
  refund(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('receiptId', new ParseUUIDPipe()) receiptId: string,
    @Body(new ZodPipe(PaymentBody)) body: z.infer<typeof PaymentBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) =>
      this.money.refundPayment(tx, ctxOf(req), scope, id, receiptId, body),
    );
  }

  @Post('reservations/:id/check-out')
  @HttpCode(200)
  @RequirePermission('hotel.collect')
  @BranchScoped()
  checkOut(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CheckoutBody)) body: z.infer<typeof CheckoutBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.money.checkout(tx, ctxOf(req), scope, id, body));
  }

  @Post('reservations/:id/rent')
  @HttpCode(201)
  @RequirePermission('hotel.collect')
  @BranchScoped()
  billRent(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(RentBody)) body: z.infer<typeof RentBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.money.billRent(tx, ctxOf(req), scope, id, body));
  }

  @Post('reservations/:id/collect')
  @HttpCode(201)
  @RequirePermission('hotel.collect')
  @BranchScoped()
  collect(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CollectBody)) body: z.infer<typeof CollectBody>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, (tx) => this.money.collect(tx, ctxOf(req), scope, id, body));
  }
}
