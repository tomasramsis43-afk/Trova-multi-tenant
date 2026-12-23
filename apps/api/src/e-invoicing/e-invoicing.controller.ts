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
import { SessionGuard } from '../auth/session.guard.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { recentCalls } from '../integrations/outside-call.service.js';
import { EInvoicingService } from './e-invoicing.service.js';
import { ZatcaOnboarding } from './onboarding.service.js';
import { ZATCA_ENVIRONMENTS } from './zatca/unit.js';

const ConnectBody = z.strictObject({
  environment: z.enum(ZATCA_ENVIRONMENTS),
  otp: z.string().regex(/^\d{6}$/),
});
const SwitchBody = z.strictObject({
  enabled: z.boolean(),
  /** Switching off: the person was told that invoices will stop going to the authority. */
  acknowledged: z.boolean().default(false),
});
const ListQuery = z.strictObject({
  status: z
    .enum(['pending', 'blocked', 'signed', 'failed', 'cleared', 'reported', 'rejected'])
    .optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

@Controller('e-invoicing')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('e_invoicing')
export class EInvoicingController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly service: EInvoicingService,
    private readonly onboarding: ZatcaOnboarding,
  ) {}

  private ctx(req: AuthzRequest) {
    return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
  }

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    // Queueing many documents again takes longer than the default five seconds allow.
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
    await this.onboarding.connect(this.ctx(req), body.environment, body.otp);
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
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.inTenant(req, (tx) => this.service.retry(tx, this.ctx(req), id));
  }

  /** The signed file, as JSON: the web app saves it, so nothing is ever opened as a page. */
  @Get('documents/:id/file')
  @RequirePermission('e_invoicing.documents.view')
  file(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.service.file(tx, id));
  }

  @Get('calls')
  @RequirePermission('e_invoicing.documents.view')
  calls(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => recentCalls(tx, 'zatca', 50));
  }
}
