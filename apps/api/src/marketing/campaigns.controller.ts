import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { SessionGuard } from '../auth/session.guard.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { MailError, Mailer } from '../mail/mailer.js';
import { fill, normalizeEmail, normalizePhone } from './addresses.js';
import { CampaignsService } from './campaigns.service.js';
import { Audience, audit, companyName, ctxOf, inTenant, requireAudience, text } from './common.js';
import { CampaignSender, footer, oneLine, senderName } from './sender.js';
import { isReservedEmail } from '../auth/staff.js';

const CampaignBody = z.strictObject({
  name: text(120),
  channel: z.enum(['email', 'whatsapp']),
  subject: text(150).nullable().optional(),
  body: z.string().trim().min(1).max(5000),
  replyTo: z.email().max(200).nullable().optional(),
  audience: Audience,
});
type CampaignBody = z.infer<typeof CampaignBody>;
const PreviewBody = z.strictObject({ channel: z.enum(['email', 'whatsapp']), audience: Audience });
const LaunchBody = z.strictObject({ scheduledAt: z.iso.datetime({ offset: true }).optional() });
const OptoutBody = z.strictObject({
  channel: z.enum(['email', 'whatsapp']),
  address: text(200),
});
const PAGE = 100;

@Controller('marketing')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('marketing')
export class CampaignsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly campaigns: CampaignsService,
    private readonly sender: CampaignSender,
    private readonly mailer: Mailer,
    private readonly limiter: RateLimiter,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Get('campaigns')
  @RequirePermission('marketing.campaigns.view')
  list(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, async (tx) => {
      const rows = await tx.mktCampaign.findMany({ orderBy: { createdAt: 'desc' }, take: 200 });
      const counts = await this.campaigns.counts(
        tx,
        rows.map((r) => r.id),
      );
      return {
        email: await this.sender.allowance(tx, req.auth!.tenantId!),
        campaigns: rows.map((c) => ({ ...c, counts: counts(c.id) })),
      };
    });
  }

  @Get('campaigns/:id')
  @RequirePermission('marketing.campaigns.view')
  one(@Req() req: AuthzRequest, @Param('id', ParseUUIDPipe) id: string) {
    return inTenant(this.prisma, req, async (tx) => {
      const c = await tx.mktCampaign.findUnique({ where: { id } });
      if (!c) throw new NotFoundException({ code: 'CAMPAIGN_NOT_FOUND' });
      const counts = await this.campaigns.counts(tx, [id]);
      return { ...c, counts: counts(id) };
    });
  }

  /** The list of people reached is what `manage` and `send` are for. */
  @Get('campaigns/:id/recipients')
  @RequirePermission('marketing.campaigns.send')
  recipients(
    @Req() req: AuthzRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('page') page = '1',
  ) {
    const n = Math.max(1, Number.parseInt(page, 10) || 1);
    return inTenant(this.prisma, req, async (tx) => {
      const where = { campaignId: id };
      const rows = await tx.mktRecipient.findMany({
        where,
        select: { id: true, name: true, address: true, status: true, sentAt: true, error: true },
        orderBy: { id: 'asc' },
        skip: (n - 1) * PAGE,
        take: PAGE,
      });
      return { total: await tx.mktRecipient.count({ where }), pageSize: PAGE, recipients: rows };
    });
  }

  @Post('audience')
  @HttpCode(200)
  @RequirePermission('marketing.campaigns.manage')
  preview(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(PreviewBody)) body: z.infer<typeof PreviewBody>,
  ) {
    requireAudience(req, body.audience);
    return inTenant(this.prisma, req, async (tx) => {
      const r = await this.campaigns.resolveAudience(
        tx,
        req.auth!.tenantId!,
        body.channel,
        body.audience,
        req.access!.modules,
      );
      return {
        count: r.contacts.length,
        noAddress: r.noAddress,
        optedOut: r.optedOut,
        duplicates: r.duplicates,
      };
    });
  }

  @Post('campaigns')
  @RequirePermission('marketing.campaigns.manage')
  create(@Req() req: AuthzRequest, @Body(new ZodPipe(CampaignBody)) body: CampaignBody) {
    requireAudience(req, body.audience);
    return inTenant(this.prisma, req, (tx) => this.campaigns.create(tx, ctxOf(req), body));
  }

  @Put('campaigns/:id')
  @RequirePermission('marketing.campaigns.manage')
  update(
    @Req() req: AuthzRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(CampaignBody)) body: CampaignBody,
  ) {
    requireAudience(req, body.audience);
    return inTenant(this.prisma, req, (tx) => this.campaigns.update(tx, ctxOf(req), id, body));
  }

  @Delete('campaigns/:id')
  @HttpCode(204)
  @RequirePermission('marketing.campaigns.manage')
  async remove(@Req() req: AuthzRequest, @Param('id', ParseUUIDPipe) id: string) {
    await inTenant(this.prisma, req, (tx) => this.campaigns.remove(tx, ctxOf(req), id));
  }

  @Post('campaigns/:id/send')
  @HttpCode(200)
  @RequirePermission('marketing.campaigns.send')
  async launch(
    @Req() req: AuthzRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(LaunchBody)) body: z.infer<typeof LaunchBody>,
  ) {
    const at = body.scheduledAt ? new Date(body.scheduledAt) : null;
    await inTenant(this.prisma, req, (tx) =>
      this.campaigns.launch(tx, ctxOf(req), id, req.access!.modules, at, (audience) =>
        requireAudience(req, audience),
      ),
    );
    return { launched: true };
  }

  @Post('campaigns/:id/cancel')
  @HttpCode(200)
  @RequirePermission('marketing.campaigns.send')
  async cancel(@Req() req: AuthzRequest, @Param('id', ParseUUIDPipe) id: string) {
    await inTenant(this.prisma, req, (tx) => this.campaigns.cancel(tx, ctxOf(req), id));
    return { cancelled: true };
  }

  @Post('campaigns/:id/resume')
  @HttpCode(200)
  @RequirePermission('marketing.campaigns.send')
  async resume(@Req() req: AuthzRequest, @Param('id', ParseUUIDPipe) id: string) {
    await inTenant(this.prisma, req, (tx) => this.campaigns.resume(tx, ctxOf(req), id));
    return { resumed: true };
  }

  /** The message as it would arrive, mailed to the person asking and nobody else. */
  @Post('campaigns/:id/test')
  @HttpCode(200)
  @RequirePermission('marketing.campaigns.send')
  async test(@Req() req: AuthzRequest, @Param('id', ParseUUIDPipe) id: string) {
    // Tests use the shared sender too and are not in the daily count, so they are few.
    const day = 24 * 60 * 60 * 1000;
    this.limiter.hit(`mkt-test:user:${req.auth!.userId}`, 5, day);
    this.limiter.hit('mkt-test:platform', 20, day);
    const { c, company, to } = await inTenant(this.prisma, req, async (tx) => {
      const c = await tx.mktCampaign.findUnique({ where: { id } });
      if (!c) throw new NotFoundException({ code: 'CAMPAIGN_NOT_FOUND' });
      if (c.channel !== 'email') throw new ConflictException({ code: 'EMAIL_ONLY' });
      const user = await tx.user.findUniqueOrThrow({
        where: { id: req.auth!.userId },
        select: { email: true },
      });
      return { c, company: await companyName(tx, req.auth!.tenantId!), to: user.email };
    });
    // An employee account has no mailbox to send the test to.
    if (isReservedEmail(to)) throw new ConflictException({ code: 'NO_MAILBOX' });
    const name = 'اسم العميل';
    try {
      await this.mailer.send({
        to,
        subject: oneLine(`[تجربة] ${fill(c.subject ?? '', name, company)}`),
        text: fill(c.body, name, company) + footer(company, `${this.env.WEB_ORIGIN}/u/test`),
        fromName: senderName(company),
        ...(c.replyTo ? { replyTo: c.replyTo } : {}),
      });
    } catch (err) {
      if (err instanceof MailError) throw new ConflictException({ code: 'MAIL_REJECTED' });
      throw err;
    }
    return { to };
  }

  /** The text and link of one WhatsApp message, for the person to send from their phone. */
  @Post('campaigns/:id/recipients/:recipientId/whatsapp')
  @HttpCode(200)
  @RequirePermission('marketing.campaigns.send')
  whatsapp(
    @Req() req: AuthzRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('recipientId', ParseUUIDPipe) recipientId: string,
  ) {
    return inTenant(this.prisma, req, async (tx) => {
      const tenantId = req.auth!.tenantId!;
      const c = await this.campaigns.lock(tx, id);
      if (c.channel !== 'whatsapp' || c.status !== 'sending') {
        throw new ConflictException({ code: 'CAMPAIGN_NOT_ACTIVE' });
      }
      const r = await tx.mktRecipient.findFirst({
        where: { id: recipientId, campaignId: id, status: 'pending' },
      });
      if (!r) throw new NotFoundException({ code: 'RECIPIENT_NOT_FOUND' });
      if (await tx.mktOptout.count({ where: { channel: 'whatsapp', address: r.address } })) {
        await tx.mktRecipient.update({ where: { id: r.id }, data: { status: 'skipped' } });
        await this.campaigns.finishIfDone(tx, id);
        return { optedOut: true as const };
      }
      const company = await companyName(tx, tenantId);
      const link = this.sender.link(r.id);
      const message = fill(c.body, r.name, company) + footer(company, link);
      return {
        optedOut: false as const,
        url: `https://wa.me/${r.address}?text=${encodeURIComponent(message)}`,
      };
    });
  }

  @Post('campaigns/:id/recipients/:recipientId/sent')
  @HttpCode(200)
  @RequirePermission('marketing.campaigns.send')
  markSent(
    @Req() req: AuthzRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('recipientId', ParseUUIDPipe) recipientId: string,
  ) {
    return inTenant(this.prisma, req, async (tx) => {
      const c = await this.campaigns.lock(tx, id);
      if (c.channel !== 'whatsapp' || c.status !== 'sending') {
        throw new ConflictException({ code: 'CAMPAIGN_NOT_ACTIVE' });
      }
      const { count } = await tx.mktRecipient.updateMany({
        where: { id: recipientId, campaignId: id, status: 'pending' },
        data: { status: 'sent', sentAt: new Date() },
      });
      if (!count) throw new NotFoundException({ code: 'RECIPIENT_NOT_FOUND' });
      return { finished: await this.campaigns.finishIfDone(tx, id) };
    });
  }

  @Get('optouts')
  @RequirePermission('marketing.campaigns.manage')
  optouts(@Req() req: AuthzRequest) {
    return inTenant(this.prisma, req, (tx) =>
      tx.mktOptout.findMany({
        select: { channel: true, address: true, source: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: 1000,
      }),
    );
  }

  /** Someone asked by phone or in person. There is no removing: that is theirs to undo. */
  @Post('optouts')
  @HttpCode(200)
  @RequirePermission('marketing.campaigns.manage')
  addOptout(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(OptoutBody)) body: z.infer<typeof OptoutBody>,
  ) {
    return inTenant(this.prisma, req, async (tx) => {
      const tenantId = req.auth!.tenantId!;
      const { countryCode } = await tx.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { countryCode: true },
      });
      const address =
        body.channel === 'email'
          ? normalizeEmail(body.address)
          : normalizePhone(body.address, countryCode);
      if (!address) throw new ConflictException({ code: 'BAD_ADDRESS' });
      await tx.mktOptout.createMany({
        data: [{ tenantId, channel: body.channel, address, source: 'manual' }],
        skipDuplicates: true,
      });
      await audit(tx, ctxOf(req), 'optout.added', 'mkt_optout', tenantId, {
        channel: body.channel,
      });
      return { address };
    });
  }
}
