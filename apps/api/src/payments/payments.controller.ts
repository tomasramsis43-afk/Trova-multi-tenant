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
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { SessionGuard } from '../auth/session.guard.js';
import {
  AllowWhenInactive,
  PermissionGuard,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PaymentsService, type CheckoutOptions } from './payments.service.js';

const CheckoutBody = z.strictObject({
  planId: z.string().uuid(),
  seats: z.number().int().min(1).max(10_000),
});

const HOUR = 60 * 60 * 1000;

/** Paying for the subscription. Open while it is inactive: that is when it is needed. */
@Controller('subscription')
@UseGuards(SessionGuard, PermissionGuard)
export class PaymentsController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly limiter: RateLimiter,
  ) {}

  private ctx(req: AuthzRequest) {
    return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
  }

  @Get('checkout')
  @RequirePermission('company.settings.manage')
  options(@Req() req: AuthzRequest): Promise<CheckoutOptions> {
    return this.payments.options(this.ctx(req));
  }

  @Post('checkout')
  @HttpCode(200)
  @RequirePermission('company.settings.manage')
  @AllowWhenInactive()
  checkout(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(CheckoutBody)) body: z.infer<typeof CheckoutBody>,
  ): Promise<{ url: string }> {
    this.limiter.hit(`checkout:${req.auth!.tenantId}`, 10, HOUR);
    return this.payments.checkout(this.ctx(req), body.planId, body.seats);
  }

  @Post('payments/:id/check')
  @HttpCode(200)
  @RequirePermission('company.settings.manage')
  @AllowWhenInactive()
  check(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<{ status: string }> {
    this.limiter.hit(`payment-check:${req.auth!.tenantId}`, 30, HOUR);
    return this.payments.check(this.ctx(req), id);
  }
}

/** Called by Paymob's servers: no session. The signature is the only proof. */
@Controller('payments/paymob')
export class PaymobWebhookController {
  constructor(private readonly payments: PaymentsService) {}

  @Post('webhook')
  @HttpCode(200)
  async webhook(@Body() body: unknown, @Query('hmac') hmac: unknown): Promise<{ ok: true }> {
    const signature = typeof hmac === 'string' ? hmac : '';
    if ((await this.payments.callback(body, signature)) === 'bad_signature') {
      throw new UnauthorizedException({ code: 'BAD_SIGNATURE' });
    }
    return { ok: true };
  }
}
