import {
  Body,
  Controller,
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
import type { TenantTx } from '@trova/db';
import { DateOnly } from '../accounting/dates.js';
import { SessionGuard } from '../auth/session.guard.js';
import {
  PermissionGuard,
  RequireAnyPermission,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { ctxOf, inTenant, need, text, uuid } from './common.js';
import { ImmunizationsService } from './immunizations.service.js';

const doseNo = z.number().int().min(1).max(20);
const VaccineBody = z.strictObject({
  name: text(100),
  itemId: uuid.nullable().optional(),
  isActive: z.boolean().optional(),
  doses: z
    .array(
      z.strictObject({
        doseNo,
        dueAge: z.number().int().min(0).max(1200),
        dueUnit: z.enum(['day', 'month']),
        minIntervalDays: z.number().int().min(1).max(3650).nullable(),
      }),
    )
    .max(20)
    .refine((d) => new Set(d.map((x) => x.doseNo)).size === d.length),
});
const detail = {
  lotNo: text(100).nullable().optional(),
  expiry: DateOnly.nullable().optional(),
  site: text(100).nullable().optional(),
  outsidePlace: text(200).nullable().optional(),
  note: text(1000).nullable().optional(),
  earlyAck: z.boolean().optional(),
  expiredAck: z.boolean().optional(),
};
const DoseBody = z.strictObject({
  id: uuid,
  vaccineId: uuid,
  doseNo,
  givenOn: DateOnly,
  givenBy: text(200),
  here: z.boolean(),
  allergyAck: z.boolean().optional(),
  warehouseId: uuid.optional(),
  bill: z.strictObject({ appointmentId: uuid, serviceId: uuid }).optional(),
  ...detail,
});
const CorrectBody = z.strictObject({
  reason: text(500),
  givenOn: DateOnly.optional(),
  givenBy: text(200).optional(),
  ...detail,
});
const Reason = z.strictObject({ reason: text(500) });
const ItemsQuery = z.strictObject({ q: text(100) });
const OptionsQuery = z.strictObject({ vaccineId: uuid });

const WRITE = ['clinic.records.write', 'clinic.nursing.write'] as const;

/** Vaccines and immunization records: medical, so records rights go with every patient route. */
@Controller('clinic')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('clinic')
export class ImmunizationsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly immunizations: ImmunizationsService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return inTenant(this.prisma, req, fn);
  }

  @Get('vaccines')
  @RequireAnyPermission('clinic.records.view', 'clinic.setup.manage')
  vaccines(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.immunizations.vaccines(tx));
  }

  @Get('vaccine-items')
  @RequirePermission('clinic.setup.manage')
  items(@Req() req: AuthzRequest, @Query(new ZodPipe(ItemsQuery)) q: z.infer<typeof ItemsQuery>) {
    return this.inTenant(req, (tx) => this.immunizations.items(tx, q.q));
  }

  @Post('vaccines')
  @HttpCode(201)
  @RequirePermission('clinic.setup.manage')
  create(@Req() req: AuthzRequest, @Body(new ZodPipe(VaccineBody)) b: z.infer<typeof VaccineBody>) {
    return this.inTenant(req, (tx) => this.immunizations.saveVaccine(tx, ctxOf(req), null, b));
  }

  @Put('vaccines/:id')
  @RequirePermission('clinic.setup.manage')
  update(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(VaccineBody)) b: z.infer<typeof VaccineBody>,
  ) {
    return this.inTenant(req, (tx) => this.immunizations.saveVaccine(tx, ctxOf(req), id, b));
  }

  @Get('immunization-due')
  @RequireAnyPermission(...WRITE)
  due(@Req() req: AuthzRequest) {
    need(req, 'clinic.records.view');
    return this.inTenant(req, (tx) => this.immunizations.due(tx, ctxOf(req)));
  }

  @Get('patients/:id/immunizations')
  @RequirePermission('clinic.records.view')
  file(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.immunizations.file(tx, ctxOf(req), id));
  }

  @Get('patients/:id/immunization-options')
  @RequireAnyPermission(...WRITE)
  options(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query(new ZodPipe(OptionsQuery)) q: z.infer<typeof OptionsQuery>,
  ) {
    need(req, 'clinic.records.view');
    return this.inTenant(req, (tx) => this.immunizations.options(tx, ctxOf(req), id, q.vaccineId));
  }

  @Post('patients/:id/immunizations')
  @HttpCode(201)
  @RequireAnyPermission(...WRITE)
  record(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(DoseBody)) b: z.infer<typeof DoseBody>,
  ) {
    need(req, 'clinic.records.view');
    return this.inTenant(req, (tx) => this.immunizations.record(tx, ctxOf(req), id, b));
  }

  @Patch('immunizations/:id')
  @RequireAnyPermission(...WRITE)
  async correct(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CorrectBody)) b: z.infer<typeof CorrectBody>,
  ) {
    need(req, 'clinic.records.view');
    await this.inTenant(req, (tx) => this.immunizations.correct(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Post('immunizations/:id/void')
  @HttpCode(200)
  @RequireAnyPermission(...WRITE)
  async void(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(Reason)) b: z.infer<typeof Reason>,
  ) {
    need(req, 'clinic.records.view');
    await this.inTenant(req, (tx) => this.immunizations.void(tx, ctxOf(req), id, b.reason));
    return { ok: true };
  }
}
