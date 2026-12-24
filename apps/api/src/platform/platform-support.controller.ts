import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import type { AuthedRequest } from '../auth/auth.types.js';
import { SessionGuard } from '../auth/session.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { NotifyService } from '../notifications/notify.service.js';
import {
  messagesOf,
  Reply,
  TICKET_SELECT,
  type MessageView,
  type TicketView,
} from '../support/support.shared.js';
import { PlatformGuard } from './platform.guard.js';
import { loginName } from '../auth/staff.js';

const ListQuery = z.strictObject({
  status: z.enum(['open', 'answered', 'closed']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export type PlatformTicketView = TicketView & {
  companyId: string;
  companyName: string;
  authorEmail: string;
};

const SELECT = {
  ...TICKET_SELECT,
  tenantId: true,
  createdBy: true,
  tenant: { select: { legalName: true } },
  author: { select: { email: true } },
} as const;

type Row = TicketView & {
  tenantId: string;
  createdBy: string;
  tenant: { legalName: string };
  author: { email: string };
};

const view = ({ tenantId, createdBy: _c, tenant, author, ...t }: Row): PlatformTicketView => ({
  ...t,
  companyId: tenantId,
  companyName: tenant.legalName,
  authorEmail: loginName(author.email),
});

const TemplateBody = z.strictObject({
  title: z.string().trim().min(1).max(100),
  body: z.string().trim().min(1).max(4000),
});

/** Ready answers staff pick from when replying; every company's tickets share them. */
@Controller('platform/support/templates')
@UseGuards(SessionGuard, PlatformGuard)
export class PlatformTemplatesController {
  constructor(private readonly prisma: PrismaService) {}

  private run<T>(req: AuthedRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ userId: req.auth!.userId, platform: true }, fn);
  }

  @Get()
  list(@Req() req: AuthedRequest) {
    return this.run(req, (tx) =>
      tx.supportTemplate.findMany({
        select: { id: true, title: true, body: true },
        orderBy: { title: 'asc' },
        take: 200,
      }),
    );
  }

  @Post()
  @HttpCode(201)
  add(
    @Req() req: AuthedRequest,
    @Body(new ZodPipe(TemplateBody)) body: z.infer<typeof TemplateBody>,
  ): Promise<{ id: string }> {
    return this.run(req, (tx) => tx.supportTemplate.create({ data: body, select: { id: true } }));
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(
    @Req() req: AuthedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.run(req, (tx) => tx.supportTemplate.deleteMany({ where: { id } }));
  }
}

/** Trova's side of the support tickets: every company, staff only. */
@Controller('platform/support/tickets')
@UseGuards(SessionGuard, PlatformGuard)
export class PlatformSupportController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifier: NotifyService,
  ) {}

  private run<T>(req: AuthedRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ userId: req.auth!.userId, platform: true }, fn);
  }

  private async find(tx: TenantTx, id: string): Promise<Row> {
    const t = await tx.supportTicket.findUnique({ where: { id }, select: SELECT });
    if (!t) throw new NotFoundException({ code: 'TICKET_NOT_FOUND' });
    return t;
  }

  @Get()
  async list(
    @Req() req: AuthedRequest,
    @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>,
  ): Promise<PlatformTicketView[]> {
    const rows = await this.run(req, (tx) =>
      tx.supportTicket.findMany({
        where: q.status ? { status: q.status } : {},
        select: SELECT,
        orderBy: { lastMessageAt: 'desc' },
        take: q.limit,
        skip: q.offset,
      }),
    );
    return rows.map(view);
  }

  @Get(':id')
  ticket(
    @Req() req: AuthedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<PlatformTicketView & { messages: MessageView[] }> {
    return this.run(req, async (tx) => ({
      ...view(await this.find(tx, id)),
      messages: await messagesOf(tx, id),
    }));
  }

  @Post(':id/messages')
  @HttpCode(201)
  reply(
    @Req() req: AuthedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(Reply)) body: z.infer<typeof Reply>,
  ): Promise<{ id: string }> {
    return this.run(req, async (tx) => {
      const t = await this.find(tx, id);
      const m = await tx.supportMessage.create({
        data: {
          tenantId: t.tenantId,
          ticketId: id,
          authorId: req.auth!.userId,
          fromSupport: true,
          body: body.body,
        },
        select: { id: true },
      });
      await tx.supportTicket.updateMany({
        where: { id },
        data: { status: 'answered', lastMessageAt: new Date() },
      });
      // Someone removed from the company no longer hears about it; its owners do.
      const stillThere = await tx.membership.findFirst({
        where: { tenantId: t.tenantId, userId: t.createdBy, status: 'active' },
        select: { id: true },
      });
      const to = stillThere ? [t.createdBy] : await this.notifier.owners(tx, t.tenantId);
      await this.notifier.notify(tx, t.tenantId, to, {
        kind: 'support.reply',
        titleAr: 'رد جديد من الدعم',
        titleEn: 'Support replied',
        bodyAr: t.subject,
        bodyEn: t.subject,
        link: `/help/tickets/${id}`,
        email: true,
      });
      return { id: m.id };
    });
  }

  @Post(':id/close')
  @HttpCode(204)
  async close(
    @Req() req: AuthedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.run(req, async (tx) => {
      const t = await this.find(tx, id);
      if (t.status === 'closed') throw new ConflictException({ code: 'TICKET_CLOSED' });
      await tx.supportTicket.updateMany({ where: { id }, data: { status: 'closed' } });
    });
  }
}
