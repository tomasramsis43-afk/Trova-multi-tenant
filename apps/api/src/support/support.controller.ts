import {
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { SessionGuard } from '../auth/session.guard.js';
import {
  AllowWhenInactive,
  PermissionGuard,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { enqueue } from '../jobs/queue.js';
import { EMAIL_QUEUE } from '../notifications/notify.service.js';
import {
  CreateTicket,
  messagesOf,
  Reply,
  TICKET_SELECT,
  type MessageView,
  type TicketView,
} from './support.shared.js';

const HOUR = 60 * 60 * 1000;

/**
 * A company's own support tickets. Everyone in the company may ask for help; a member
 * sees the tickets they opened, and the company owner sees all of them. Asking for help
 * stays possible when the subscription is not active.
 */
@Controller('support/tickets')
@UseGuards(SessionGuard, PermissionGuard)
export class SupportController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly limiter: RateLimiter,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private run<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  private visible(req: AuthzRequest): { createdBy?: string } {
    return req.grants!.isOwner ? {} : { createdBy: req.auth!.userId };
  }

  private async mine(req: AuthzRequest, tx: TenantTx, id: string): Promise<TicketView> {
    const t = await tx.supportTicket.findFirst({
      where: { id, ...this.visible(req) },
      select: TICKET_SELECT,
    });
    if (!t) throw new NotFoundException({ code: 'TICKET_NOT_FOUND' });
    return t;
  }

  /** Emails Trova's support staff. The message itself stays in the app. */
  private async announce(tx: TenantTx, subject: string): Promise<void> {
    const rows = await tx.$queryRaw<{ email: string }[]>`SELECT email FROM support_recipients()`;
    for (const r of rows) {
      await enqueue(tx, EMAIL_QUEUE, {
        to: r.email,
        subject: `Trova: تذكرة دعم تنتظر الرد`,
        text: `${subject}\n\n${this.env.WEB_ORIGIN}/platform/support`,
      });
    }
  }

  @Get()
  list(@Req() req: AuthzRequest): Promise<TicketView[]> {
    return this.run(req, (tx) =>
      tx.supportTicket.findMany({
        where: this.visible(req),
        select: TICKET_SELECT,
        orderBy: { lastMessageAt: 'desc' },
        take: 100,
      }),
    );
  }

  @Get(':id')
  ticket(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<TicketView & { messages: MessageView[] }> {
    return this.run(req, async (tx) => ({
      ...(await this.mine(req, tx, id)),
      messages: await messagesOf(tx, id),
    }));
  }

  @Post()
  @HttpCode(201)
  @AllowWhenInactive()
  create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(CreateTicket)) body: z.infer<typeof CreateTicket>,
  ): Promise<{ id: string }> {
    const { tenantId, userId } = { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
    this.limiter.hit(`support:new:${userId}`, 10, HOUR);
    return this.run(req, async (tx) => {
      const t = await tx.supportTicket.create({
        data: { tenantId, createdBy: userId, category: body.category, subject: body.subject },
        select: { id: true },
      });
      await tx.supportMessage.create({
        data: { tenantId, ticketId: t.id, authorId: userId, body: body.body },
        select: { id: true },
      });
      await this.announce(tx, body.subject);
      return { id: t.id };
    });
  }

  /** A reply puts the ticket back in support's queue, also after it was closed. */
  @Post(':id/messages')
  @HttpCode(201)
  @AllowWhenInactive()
  reply(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(Reply)) body: z.infer<typeof Reply>,
  ): Promise<{ id: string }> {
    const { tenantId, userId } = { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
    this.limiter.hit(`support:reply:${userId}`, 30, HOUR);
    return this.run(req, async (tx) => {
      const t = await this.mine(req, tx, id);
      const m = await tx.supportMessage.create({
        data: { tenantId, ticketId: id, authorId: userId, body: body.body },
        select: { id: true },
      });
      await tx.supportTicket.updateMany({
        where: { id },
        data: { status: 'open', lastMessageAt: new Date() },
      });
      // One email per wait: further replies to a ticket already open add no mail.
      if (t.status !== 'open') await this.announce(tx, t.subject);
      return { id: m.id };
    });
  }

  @Post(':id/close')
  @HttpCode(204)
  @AllowWhenInactive()
  async close(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.run(req, async (tx) => {
      const t = await this.mine(req, tx, id);
      if (t.status === 'closed') throw new ConflictException({ code: 'TICKET_CLOSED' });
      await tx.supportTicket.updateMany({ where: { id }, data: { status: 'closed' } });
    });
  }
}
