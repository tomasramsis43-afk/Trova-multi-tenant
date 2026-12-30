import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { DateOnly } from '../accounting/dates.js';
import { SessionGuard } from '../auth/session.guard.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { CallsService } from './calls.service.js';
import { ctxOf, inTenant, may, text, uuid } from './common.js';
import { AppointmentRequestsService } from './requests.service.js';

const DisplayBody = z.strictObject({ branchId: uuid });
const SettingsBody = z.strictObject({ webRequests: z.boolean() });
const ConfirmBody = z.strictObject({
  patientId: uuid,
  doctorId: uuid,
  date: DateOnly,
  startMinute: z.number().int().min(0).max(1439),
  outsideHours: z.boolean().optional(),
});
const DeclineBody = z.strictObject({ reason: text(500) });

/** The front desk: calling patients, the call screens, and requests from the website. */
@Controller('clinic')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('clinic')
export class FrontController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly calls: CallsService,
    private readonly requests: AppointmentRequestsService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return inTenant(this.prisma, req, fn);
  }

  @Post('appointments/:id/call')
  @HttpCode(200)
  @RequirePermission('clinic.appointments.manage')
  call(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.calls.call(tx, ctxOf(req), id));
  }

  @Get('call-displays')
  @RequirePermission('clinic.setup.manage')
  displays(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.calls.displays(tx));
  }

  @Post('call-displays')
  @HttpCode(201)
  @RequirePermission('clinic.setup.manage')
  createDisplay(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(DisplayBody)) b: z.infer<typeof DisplayBody>,
  ) {
    return this.inTenant(req, (tx) => this.calls.createDisplay(tx, ctxOf(req), b.branchId));
  }

  @Delete('call-displays/:branchId')
  @HttpCode(204)
  @RequirePermission('clinic.setup.manage')
  async revokeDisplay(
    @Req() req: AuthzRequest,
    @Param('branchId', new ParseUUIDPipe()) branchId: string,
  ): Promise<void> {
    await this.inTenant(req, (tx) => this.calls.revokeDisplay(tx, ctxOf(req), branchId));
  }

  @Get('appointment-requests')
  @RequirePermission('clinic.appointments.manage')
  list(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.requests.list(tx, may(req, 'clinic.patients.view')));
  }

  @Get('appointment-requests/count')
  @RequirePermission('clinic.appointments.manage')
  count(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.requests.pendingCount(tx));
  }

  @Get('appointment-requests/settings')
  @RequirePermission('clinic.setup.manage')
  settings(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.requests.settings(tx, ctxOf(req).tenantId));
  }

  @Put('appointment-requests/settings')
  @RequirePermission('clinic.setup.manage')
  saveSettings(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SettingsBody)) b: z.infer<typeof SettingsBody>,
  ) {
    return this.inTenant(req, (tx) => this.requests.saveSettings(tx, ctxOf(req), b.webRequests));
  }

  @Post('appointment-requests/:id/confirm')
  @HttpCode(200)
  @RequirePermission('clinic.appointments.manage')
  confirm(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ConfirmBody)) b: z.infer<typeof ConfirmBody>,
  ) {
    return this.inTenant(req, (tx) => this.requests.confirm(tx, ctxOf(req), id, b));
  }

  @Post('appointment-requests/:id/decline')
  @HttpCode(200)
  @RequirePermission('clinic.appointments.manage')
  async decline(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(DeclineBody)) b: z.infer<typeof DeclineBody>,
  ) {
    await this.inTenant(req, (tx) => this.requests.decline(tx, ctxOf(req), id, b.reason));
    return { ok: true };
  }
}
