import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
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
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { ctxOf, inTenant, may, need, text, uuid } from './common.js';
import { HandoverService, type Writer } from './handover.service.js';

const CreateBody = z.strictObject({
  branchId: uuid,
  ward: text(100).nullable(),
  team: z.enum(['nursing', 'doctors']),
  shift: text(60),
  date: DateOnly,
  minute: z.number().int().min(0).max(1439),
});
const ListQuery = z.strictObject({
  branchId: uuid.optional(),
  ward: text(100).optional(),
  emergency: z.enum(['true']).optional(),
  from: DateOnly.optional(),
  to: DateOnly.optional(),
});
const NoteBody = z.strictObject({
  situation: text(4000).nullable(),
  severity: z.enum(['stable', 'watch', 'critical']).nullable(),
  tasks: z
    .array(z.strictObject({ text: text(500), dueAt: z.string().datetime().nullable().optional() }))
    .max(30),
});
const ReceiveBody = z.strictObject({ note: text(4000).nullable().optional() });
const AddendumBody = z.strictObject({ text: text(4000) });

/**
 * Only those who write on the ward: an auditor or a support visit holds view rights alone and
 * reads nothing here.
 */
const WARD = ['clinic.records.write', 'clinic.nursing.write'] as const;

const writer = (req: AuthzRequest): Writer => {
  need(req, 'clinic.records.view');
  const doctors = may(req, 'clinic.records.write');
  return { doctors, nursing: doctors || may(req, 'clinic.nursing.write') };
};

/** Shift handover. */
@Controller('clinic')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('clinic')
export class HandoverController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly handovers: HandoverService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return inTenant(this.prisma, req, fn);
  }

  @Get('handover-wards')
  @RequireAnyPermission(...WARD)
  wards(@Req() req: AuthzRequest) {
    writer(req);
    return this.inTenant(req, (tx) => this.handovers.wards(tx, ctxOf(req)));
  }

  @Get('handovers')
  @RequireAnyPermission(...WARD)
  list(@Req() req: AuthzRequest, @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    writer(req);
    return this.inTenant(req, (tx) =>
      this.handovers.list(tx, ctxOf(req), { ...q, emergency: q.emergency === 'true' }),
    );
  }

  @Post('handovers')
  @HttpCode(201)
  @RequireAnyPermission(...WARD)
  create(@Req() req: AuthzRequest, @Body(new ZodPipe(CreateBody)) b: z.infer<typeof CreateBody>) {
    const w = writer(req);
    return this.inTenant(req, (tx) => this.handovers.create(tx, ctxOf(req), b, w));
  }

  @Get('handovers/:id')
  @RequireAnyPermission(...WARD)
  handover(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const w = writer(req);
    return this.inTenant(req, (tx) => this.handovers.get(tx, ctxOf(req), id, w));
  }

  @Post('handovers/:id/refresh')
  @HttpCode(200)
  @RequireAnyPermission(...WARD)
  async refresh(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const w = writer(req);
    await this.inTenant(req, (tx) => this.handovers.refresh(tx, ctxOf(req), id, w));
    return { ok: true };
  }

  @Put('handovers/:id/patients/:rowId')
  @RequireAnyPermission(...WARD)
  async write(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('rowId', new ParseUUIDPipe()) rowId: string,
    @Body(new ZodPipe(NoteBody)) b: z.infer<typeof NoteBody>,
  ) {
    const w = writer(req);
    await this.inTenant(req, (tx) => this.handovers.write(tx, ctxOf(req), id, rowId, b, w));
    return { ok: true };
  }

  @Post('handovers/:id/take-over')
  @HttpCode(200)
  @RequireAnyPermission(...WARD)
  async takeOver(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const w = writer(req);
    await this.inTenant(req, (tx) => this.handovers.takeOver(tx, ctxOf(req), id, w));
    return { ok: true };
  }

  @Post('handovers/:id/hand-over')
  @HttpCode(200)
  @RequireAnyPermission(...WARD)
  handOver(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const w = writer(req);
    return this.inTenant(req, (tx) => this.handovers.handOver(tx, ctxOf(req), id, w));
  }

  @Post('handovers/:id/receive')
  @HttpCode(200)
  @RequireAnyPermission(...WARD)
  async receive(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ReceiveBody)) b: z.infer<typeof ReceiveBody>,
  ) {
    const w = writer(req);
    await this.inTenant(req, (tx) => this.handovers.receive(tx, ctxOf(req), id, b.note ?? null, w));
    return { ok: true };
  }

  @Post('handovers/:id/addenda')
  @HttpCode(201)
  @RequireAnyPermission(...WARD)
  async addendum(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(AddendumBody)) b: z.infer<typeof AddendumBody>,
  ) {
    const w = writer(req);
    await this.inTenant(req, (tx) => this.handovers.addendum(tx, ctxOf(req), id, b.text, w));
    return { ok: true };
  }

  @Post('handover-tasks/:id/done')
  @HttpCode(200)
  @RequireAnyPermission(...WARD)
  async done(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const w = writer(req);
    await this.inTenant(req, (tx) => this.handovers.done(tx, ctxOf(req), id, w));
    return { ok: true };
  }
}
