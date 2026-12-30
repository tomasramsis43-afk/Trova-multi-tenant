import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { SessionGuard } from '../auth/session.guard.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { ctxOf, inTenant, need, text, uuid } from './common.js';
import { CHOICE_FIELDS, CONFIRMABLE, PatientMergeService } from './patient-merge.service.js';

const choice = z.enum(['kept', 'merged']);
const MergeBody = z.strictObject({
  fromId: uuid,
  reason: text(500),
  fileNo: text(20),
  version: z.string().length(64),
  choices: z.partialRecord(z.enum(CHOICE_FIELDS), choice),
  confirm: z.array(z.enum(CONFIRMABLE)).max(CONFIRMABLE.length),
});
const PreviewQuery = z.strictObject({ from: uuid });

const merge = 'clinic.patients.merge';
/** The routes that show who a patient is ask for that right too. */
const expectPatients = (req: AuthzRequest): void => need(req, 'clinic.patients.view');
/** Medical fields are compared and written: nobody does that to what they may not. */
const expectRecords = (req: AuthzRequest): void => {
  need(req, 'clinic.records.view');
  need(req, 'clinic.records.write');
};

@Controller('clinic/patients/:id')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('clinic')
export class PatientMergeController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly merges: PatientMergeService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return inTenant(this.prisma, req, fn);
  }

  @Get('duplicates')
  @RequirePermission(merge)
  duplicates(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    expectPatients(req);
    return this.inTenant(req, (tx) => this.merges.duplicates(tx, ctxOf(req), id));
  }

  @Get('merge-preview')
  @RequirePermission(merge)
  preview(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query(new ZodPipe(PreviewQuery)) q: z.infer<typeof PreviewQuery>,
  ) {
    expectPatients(req);
    expectRecords(req);
    return this.inTenant(req, (tx) => this.merges.preview(tx, ctxOf(req), id, q.from));
  }

  @Post('merge')
  @HttpCode(200)
  @RequirePermission(merge)
  merge(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(MergeBody)) body: z.infer<typeof MergeBody>,
  ) {
    expectPatients(req);
    expectRecords(req);
    return this.inTenant(req, (tx) => this.merges.merge(tx, ctxOf(req), id, body));
  }

  @Get('merges')
  @RequirePermission('clinic.records.view')
  history(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    expectPatients(req);
    return this.inTenant(req, (tx) => this.merges.history(tx, ctxOf(req), id));
  }
}
