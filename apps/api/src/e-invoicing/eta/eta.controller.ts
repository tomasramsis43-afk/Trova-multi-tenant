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
import { SessionGuard } from '../../auth/session.guard.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../../authz/permission.guard.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { PrismaService } from '../../database/prisma.service.js';
import { recentCalls } from '../../integrations/outside-call.service.js';
import { ETA_ENVIRONMENTS } from './client.js';
import { NO_TAX_SUBTYPES, UNITS } from './document.js';
import { EtaService } from './eta.service.js';

const ConnectBody = z.strictObject({
  environment: z.enum(ETA_ENVIRONMENTS),
  clientId: z.string().trim().min(1).max(200),
  clientSecret: z.string().trim().min(1).max(200),
  activityCode: z.string().regex(/^\d{4}$/),
});
const SwitchBody = z.strictObject({
  enabled: z.boolean(),
  /** Switching off: the person was told that invoices will stop going to the authority. */
  acknowledged: z.boolean().default(false),
});
const ListQuery = z.strictObject({
  status: z
    .enum(['pending', 'blocked', 'built', 'failed', 'submitted', 'valid', 'invalid'])
    .optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
const CodesQuery = z.strictObject({
  search: z.string().trim().min(1).max(100).optional(),
  missing: z.enum(['0', '1']).default('0'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
const id = z.string().uuid();
const CodesBody = z.strictObject({
  items: z
    .array(
      z.discriminatedUnion('codeType', [
        z.strictObject({
          id,
          codeType: z.literal('GS1'),
          code: z.string().regex(/^\d{8,14}$/),
          unit: z.enum(UNITS),
        }),
        z.strictObject({
          id,
          codeType: z.literal('EGS'),
          code: z
            .string()
            .max(100)
            .regex(/^EG-\d{9}-[0-9A-Za-z._/-]+$/),
          unit: z.enum(UNITS),
        }),
      ]),
    )
    .max(200)
    .default([]),
  taxCodes: z
    .array(z.strictObject({ id, subtype: z.enum(NO_TAX_SUBTYPES).nullable() }))
    .max(100)
    .default([]),
  branches: z
    .array(
      z.strictObject({
        id,
        code: z
          .string()
          .regex(/^\d{1,10}$/)
          .nullable(),
      }),
    )
    .max(200)
    .default([]),
});

/** The Egyptian side of e-invoicing. The Saudi one is EInvoicingController. */
@Controller('e-invoicing/eta')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('e_invoicing')
export class EtaController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly service: EtaService,
  ) {}

  private ctx(req: AuthzRequest) {
    return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
  }

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    // Saving or queueing many rows takes longer than the default five seconds allow.
    return this.prisma.forContext(this.ctx(req), fn, { timeout: 30_000 });
  }

  @Get()
  @RequirePermission('e_invoicing.documents.view')
  overview(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.service.overview(tx, this.ctx(req)));
  }

  @Post('connect')
  @HttpCode(200)
  @RequirePermission('e_invoicing.settings.manage')
  async connect(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(ConnectBody)) body: z.infer<typeof ConnectBody>,
  ) {
    await this.service.connect(this.ctx(req), body);
    return this.overview(req);
  }

  @Put('switch')
  @RequirePermission('e_invoicing.settings.manage')
  async setSwitch(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SwitchBody)) body: z.infer<typeof SwitchBody>,
  ) {
    await this.inTenant(req, (tx) =>
      this.service.setEnabled(tx, this.ctx(req), body.enabled, body.acknowledged),
    );
    return this.overview(req);
  }

  @Get('codes')
  @RequirePermission('e_invoicing.documents.view')
  codes(@Req() req: AuthzRequest, @Query(new ZodPipe(CodesQuery)) q: z.infer<typeof CodesQuery>) {
    return this.inTenant(req, (tx) => this.service.codes(tx, { ...q, missing: q.missing === '1' }));
  }

  @Put('codes')
  @HttpCode(204)
  @RequirePermission('e_invoicing.settings.manage')
  async setCodes(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(CodesBody)) body: z.infer<typeof CodesBody>,
  ): Promise<void> {
    await this.inTenant(req, (tx) => this.service.setCodes(tx, this.ctx(req), body));
  }

  @Get('documents')
  @RequirePermission('e_invoicing.documents.view')
  documents(@Req() req: AuthzRequest, @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    return this.inTenant(req, (tx) => this.service.list(tx, q.status, q.limit));
  }

  @Post('documents/retry')
  @HttpCode(200)
  @RequirePermission('e_invoicing.documents.send')
  async retryAll(@Req() req: AuthzRequest): Promise<{ count: number }> {
    return {
      count: await this.inTenant(req, (tx) => this.service.retryAll(tx, this.ctx(req))),
    };
  }

  @Post('documents/:id/retry')
  @HttpCode(204)
  @RequirePermission('e_invoicing.documents.send')
  async retry(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) documentId: string,
  ): Promise<void> {
    await this.inTenant(req, (tx) => this.service.retry(tx, this.ctx(req), documentId));
  }

  @Get('documents/:id/file')
  @RequirePermission('e_invoicing.documents.view')
  file(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) documentId: string) {
    return this.inTenant(req, (tx) => this.service.file(tx, documentId));
  }

  @Get('calls')
  @RequirePermission('e_invoicing.documents.view')
  calls(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => recentCalls(tx, 'eta', 50));
  }
}
