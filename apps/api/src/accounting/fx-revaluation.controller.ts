import {
  BadRequestException,
  Body,
  ConflictException,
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
import { AuthzService } from '../authz/authz.service.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { writeAudit } from '../common/audit.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { isDuplicate } from '../restaurant/common.js';
import { DateOnly, fmt, toDate } from './dates.js';
import { FxRevaluationService, UNREALIZED, unrealizedAccounts } from './fx-revaluation.service.js';
import { findOrCreate, usable } from './template-accounts.js';

/** The chart template's «فروق صرف محققة», needed to start the settings row. */
const REALIZED_CODE = '4104';

const Currency = z.string().regex(/^[A-Z]{3}$/);
const Rate = z.string().regex(/^\d{1,10}(\.\d{1,10})?$/);
const RunBody = z.strictObject({
  date: DateOnly,
  rates: z
    .array(z.strictObject({ currency: Currency, rate: Rate.optional() }))
    .min(1)
    .max(20),
});
const PreviewQuery = z.strictObject({
  date: DateOnly,
  /** `USD:3.75,EUR:4.1`; a currency left out takes its latest saved rate. */
  rates: z
    .string()
    .regex(/^([A-Z]{3}:\d{1,10}(\.\d{1,10})?)(,[A-Z]{3}:\d{1,10}(\.\d{1,10})?){0,19}$/)
    .optional(),
});
const AccountsBody = z.strictObject({
  gainAccountId: z.string().uuid(),
  lossAccountId: z.string().uuid(),
});

const ctxOf = (req: AuthzRequest) => ({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId });
const soft = (req: AuthzRequest) =>
  AuthzService.allows(req.grants!, 'accounting.period.post_soft_closed');

/** Period-end revaluation of foreign balances. Permissions are the journal's own. */
@Controller('accounting/fx-revaluations')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('accounting')
export class FxRevaluationController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly service: FxRevaluationService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext(ctxOf(req), fn);
  }

  @Get()
  @RequirePermission('accounting.journal.view')
  async list(@Req() req: AuthzRequest) {
    const rows = await this.inTenant(req, (tx) =>
      tx.fxRevaluation.findMany({
        select: {
          id: true,
          date: true,
          currency: true,
          rate: true,
          gain: true,
          loss: true,
          reversedAt: true,
        },
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
        take: 200,
      }),
    );
    return rows.map((r) => ({
      id: r.id,
      date: fmt(r.date),
      currency: r.currency,
      rate: r.rate.toFixed(),
      gain: r.gain.toFixed(),
      loss: r.loss.toFixed(),
      reversed: r.reversedAt !== null,
    }));
  }

  @Get('preview')
  @RequirePermission('accounting.journal.view')
  preview(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(PreviewQuery)) q: z.infer<typeof PreviewQuery>,
  ) {
    const rates = (q.rates?.split(',') ?? []).map((pair) => {
      const [currency, rate] = pair.split(':') as [string, string];
      if (Number(rate) <= 0) throw new BadRequestException({ code: 'RATE_MUST_BE_POSITIVE' });
      return { currency, rate };
    });
    return this.inTenant(req, (tx) =>
      this.service.preview(tx, req.auth!.tenantId!, toDate(q.date), rates),
    );
  }

  @Post()
  @RequirePermission('accounting.journal.post')
  async run(@Req() req: AuthzRequest, @Body(new ZodPipe(RunBody)) body: z.infer<typeof RunBody>) {
    try {
      return await this.inTenant(req, async (tx) => ({
        runs: await this.service.run(tx, ctxOf(req), toDate(body.date), body.rates, soft(req)),
      }));
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'FX_REVALUATION_DUPLICATE' });
      throw err;
    }
  }

  @Post(':id/reverse')
  @HttpCode(200)
  @RequirePermission('accounting.journal.reverse')
  async reverse(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.inTenant(req, (tx) => this.service.reverse(tx, ctxOf(req), id, soft(req)));
    return { id, reversed: true };
  }
}

/** The accounts unrealised differences go to; the chart's own until others are saved. */
@Controller('accounting/fx-settings/unrealized')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('accounting')
export class FxUnrealizedSettingsController {
  constructor(private readonly prisma: PrismaService) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext(ctxOf(req), fn);
  }

  @Get()
  @RequirePermission('accounting.accounts.view')
  get(@Req() req: AuthzRequest) {
    return this.inTenant(req, async (tx) => {
      const found = await unrealizedAccounts(tx, req.auth!.tenantId!);
      return { saved: found.saved, gainAccountId: found.gain, lossAccountId: found.loss };
    });
  }

  @Put()
  @RequirePermission('accounting.accounts.manage')
  async save(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(AccountsBody)) body: z.infer<typeof AccountsBody>,
  ) {
    await this.inTenant(req, (tx) => this.store(tx, req, body));
    return { saved: true, ...body };
  }

  /** Keeps what is saved or in the chart, creates what is missing, and saves both. */
  @Post('suggested')
  @HttpCode(200)
  @RequirePermission('accounting.accounts.manage')
  async suggested(@Req() req: AuthzRequest) {
    try {
      return await this.inTenant(req, async (tx) => {
        const tenantId = req.auth!.tenantId!;
        const found = await unrealizedAccounts(tx, tenantId);
        const pick = async (id: string | null, side: 'gain' | 'loss') => {
          const { code, type } = UNREALIZED[side];
          if (id && (await tx.account.count({ where: { id, ...usable(type) } }))) return id;
          return findOrCreate(tx, tenantId, code, type);
        };
        const body = {
          gainAccountId: await pick(found.gain, 'gain'),
          lossAccountId: await pick(found.loss, 'loss'),
        };
        await this.store(tx, req, body);
        return { saved: true, ...body };
      });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'ACCOUNT_CODE_TAKEN' });
      throw err;
    }
  }

  private async store(
    tx: TenantTx,
    req: AuthzRequest,
    body: z.infer<typeof AccountsBody>,
  ): Promise<void> {
    const tenantId = req.auth!.tenantId!;
    const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { baseCurrency: true },
    });
    const sides = [
      [body.gainAccountId, 'gain'],
      [body.lossAccountId, 'loss'],
    ] as const;
    for (const [id, side] of sides) {
      const account = await tx.account.findFirst({
        where: { id, ...usable(UNREALIZED[side].type) },
        select: { currency: true },
      });
      if (!account || (account.currency && account.currency !== baseCurrency)) {
        throw new BadRequestException({ code: 'FX_UNREALIZED_ACCOUNT_INVALID' });
      }
    }
    const data = {
      unrealizedGainAccountId: body.gainAccountId,
      unrealizedLossAccountId: body.lossAccountId,
    };
    const row = await tx.fxSettings.findUnique({ where: { tenantId }, select: { tenantId: true } });
    if (row) {
      await tx.fxSettings.update({ where: { tenantId }, data });
    } else {
      const realizedAccountId = await findOrCreate(tx, tenantId, REALIZED_CODE, 'revenue');
      await tx.fxSettings.create({ data: { tenantId, realizedAccountId, ...data } });
    }
    await writeAudit(tx, {
      tenantId,
      actorId: req.auth!.userId,
      action: 'fx_settings.update',
      entity: 'tenant',
      entityId: tenantId,
      after: body,
    });
  }
}
