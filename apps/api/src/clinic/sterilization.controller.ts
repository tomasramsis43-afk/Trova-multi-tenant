import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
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
import { ctxOf, inTenant, may, text, uuid } from './common.js';
import { SterilizationService } from './sterilization.service.js';

const SetFields = {
  code: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9/-]{0,29}$/),
  name: text(160),
  contents: text(4000),
  place: text(100).nullable(),
  sterileDays: z.number().int().min(1).max(730),
  isActive: z.boolean(),
};
const SetBody = z
  .strictObject(SetFields)
  .partial()
  .required({ code: true, name: true, contents: true, sterileDays: true });
const SetPatch = z
  .strictObject(SetFields)
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const SterilizerFields = {
  name: text(100),
  place: text(100).nullable(),
  biologicalRequired: z.boolean(),
  isActive: z.boolean(),
};
const SterilizerBody = z.strictObject(SterilizerFields).partial().required({ name: true });
const SterilizerPatch = z
  .strictObject(SterilizerFields)
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const StepBody = z.strictObject({ to: z.enum(['dirty', 'washed', 'packed']) });
const LoadBody = z.strictObject({
  sterilizerId: uuid,
  cycleNo: z.number().int().min(1).max(1_000_000).optional(),
  programme: text(100),
  setIds: z.array(uuid).min(1).max(100),
  biologicalRequired: z.boolean().optional(),
});
const ResultBody = z.strictObject({
  temperature: z.string().regex(/^\d{2,3}(\.\d)?$/),
  minutes: z.number().int().min(1).max(1440),
  pressureKpa: z.number().int().min(0).max(1000).optional(),
  physicalPass: z.boolean(),
  chemicalPass: z.boolean(),
});
const UsedBody = z.strictObject({ exposure: z.boolean().optional() });
const BiologicalBody = z.strictObject({ pass: z.boolean() });
const IssueBody = z.strictObject({ operationId: uuid.optional(), ward: text(100).optional() });

const manage = 'clinic.sterilization.manage';
/** Whoever is in the theatre may say a set was opened. */
const USERS = [manage, 'clinic.records.write', 'clinic.nursing.write'] as const;

/** Central sterilization. */
@Controller('clinic')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('clinic')
export class SterilizationController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cssd: SterilizationService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return inTenant(this.prisma, req, fn);
  }

  private async done(req: AuthzRequest, fn: (tx: TenantTx) => Promise<unknown>) {
    await this.inTenant(req, fn);
    return { ok: true };
  }

  @Get('cssd/sets')
  @RequirePermission(manage)
  sets(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.cssd.sets(tx, ctxOf(req)));
  }

  @Get('cssd/sets/:id')
  @RequirePermission(manage)
  set(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.cssd.history(tx, ctxOf(req), id));
  }

  @Post('cssd/sets')
  @HttpCode(201)
  @RequirePermission(manage)
  addSet(@Req() req: AuthzRequest, @Body(new ZodPipe(SetBody)) b: z.infer<typeof SetBody>) {
    return this.inTenant(req, (tx) => this.cssd.addSet(tx, ctxOf(req), b));
  }

  @Patch('cssd/sets/:id')
  @RequirePermission(manage)
  updateSet(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(SetPatch)) b: z.infer<typeof SetPatch>,
  ) {
    return this.done(req, (tx) => this.cssd.updateSet(tx, ctxOf(req), id, b));
  }

  @Post('cssd/sets/:id/step')
  @HttpCode(200)
  @RequirePermission(manage)
  step(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(StepBody)) b: z.infer<typeof StepBody>,
  ) {
    return this.done(req, (tx) => this.cssd.step(tx, ctxOf(req), id, b.to));
  }

  @Post('cssd/sets/:id/issue')
  @HttpCode(200)
  @RequirePermission(manage)
  issue(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(IssueBody)) b: z.infer<typeof IssueBody>,
  ) {
    return this.done(req, (tx) => this.cssd.issue(tx, ctxOf(req), id, b));
  }

  @Post('cssd/uses/:id/used')
  @HttpCode(200)
  @RequireAnyPermission(...USERS)
  used(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(UsedBody)) b: z.infer<typeof UsedBody>,
  ) {
    return this.done(req, (tx) => this.cssd.used(tx, ctxOf(req), id, b.exposure));
  }

  @Post('cssd/uses/:id/return')
  @HttpCode(200)
  @RequirePermission(manage)
  returnUnused(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.done(req, (tx) => this.cssd.returnUnused(tx, ctxOf(req), id));
  }

  @Get('cssd/operations')
  @RequirePermission(manage)
  operations(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.cssd.operations(tx, ctxOf(req)));
  }

  @Get('operations/:id/sets')
  @RequireAnyPermission(manage, 'clinic.records.view')
  forOperation(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.cssd.forOperation(tx, ctxOf(req), id));
  }

  @Get('cssd/sterilizers')
  @RequirePermission(manage)
  sterilizers(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.cssd.sterilizers(tx));
  }

  @Post('cssd/sterilizers')
  @HttpCode(201)
  @RequirePermission(manage)
  addSterilizer(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SterilizerBody)) b: z.infer<typeof SterilizerBody>,
  ) {
    return this.inTenant(req, (tx) => this.cssd.addSterilizer(tx, ctxOf(req), b));
  }

  @Patch('cssd/sterilizers/:id')
  @RequirePermission(manage)
  updateSterilizer(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(SterilizerPatch)) b: z.infer<typeof SterilizerPatch>,
  ) {
    return this.done(req, (tx) => this.cssd.updateSterilizer(tx, ctxOf(req), id, b));
  }

  @Get('cssd/loads')
  @RequirePermission(manage)
  loads(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.cssd.loads(tx));
  }

  @Get('cssd/loads/:id')
  @RequirePermission(manage)
  load(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const records = may(req, 'clinic.records.view');
    return this.inTenant(req, (tx) => this.cssd.load(tx, ctxOf(req), id, records));
  }

  @Post('cssd/loads')
  @HttpCode(201)
  @RequirePermission(manage)
  createLoad(@Req() req: AuthzRequest, @Body(new ZodPipe(LoadBody)) b: z.infer<typeof LoadBody>) {
    return this.inTenant(req, (tx) => this.cssd.createLoad(tx, ctxOf(req), b));
  }

  @Post('cssd/loads/:id/result')
  @HttpCode(200)
  @RequirePermission(manage)
  result(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ResultBody)) b: z.infer<typeof ResultBody>,
  ) {
    return this.done(req, (tx) => this.cssd.result(tx, ctxOf(req), id, b));
  }

  @Post('cssd/loads/:id/biological')
  @HttpCode(200)
  @RequirePermission(manage)
  biological(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(BiologicalBody)) b: z.infer<typeof BiologicalBody>,
  ) {
    return this.done(req, (tx) => this.cssd.biological(tx, ctxOf(req), id, b.pass));
  }
}
