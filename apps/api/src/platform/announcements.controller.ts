import {
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { AuthedRequest } from '../auth/auth.types.js';
import { SessionGuard } from '../auth/session.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { PlatformGuard } from './platform.guard.js';

const AnnouncementBody = z.strictObject({
  message: z.string().trim().min(1).max(500),
  countryCode: z.enum(['SA', 'EG']).nullable(),
  days: z.number().int().min(1).max(90),
});

/** Trova staff say something to companies: maintenance, a new feature. */
@Controller('platform/announcements')
@UseGuards(SessionGuard, PlatformGuard)
export class PlatformAnnouncementsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(@Req() req: AuthedRequest) {
    return this.prisma.forContext({ userId: req.auth!.userId, platform: true }, (tx) =>
      tx.platformAnnouncement.findMany({
        select: { id: true, message: true, countryCode: true, endsAt: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
    );
  }

  @Post()
  @HttpCode(201)
  async create(
    @Req() req: AuthedRequest,
    @Body(new ZodPipe(AnnouncementBody)) body: z.infer<typeof AnnouncementBody>,
  ) {
    const userId = req.auth!.userId;
    return this.prisma.forContext({ userId, platform: true }, (tx) =>
      tx.platformAnnouncement.create({
        data: {
          message: body.message,
          countryCode: body.countryCode,
          endsAt: new Date(Date.now() + body.days * 24 * 60 * 60 * 1000),
          createdBy: userId,
        },
        select: { id: true },
      }),
    );
  }

  @Post(':id/end')
  @HttpCode(200)
  async end(@Req() req: AuthedRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.prisma.forContext({ userId: req.auth!.userId, platform: true }, async (tx) => {
      const { count } = await tx.platformAnnouncement.updateMany({
        where: { id, endsAt: { gt: new Date() } },
        data: { endsAt: new Date() },
      });
      if (count === 0) throw new NotFoundException({ code: 'ANNOUNCEMENT_NOT_FOUND' });
      return { id };
    });
  }
}

/** What the signed-in user's company should be reading now. */
@Controller('announcements')
@UseGuards(SessionGuard)
export class AnnouncementsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async current(@Req() req: AuthedRequest) {
    const { tenantId, userId } = req.auth!;
    if (!tenantId) return [];
    return this.prisma.forContext({ tenantId, userId }, async (tx) => {
      const company = await tx.tenant.findUnique({
        where: { id: tenantId },
        select: { countryCode: true },
      });
      if (!company) return [];
      return tx.platformAnnouncement.findMany({
        where: {
          endsAt: { gt: new Date() },
          OR: [{ countryCode: null }, { countryCode: company.countryCode }],
        },
        select: { id: true, message: true },
        orderBy: { createdAt: 'desc' },
        // Closed ones are filtered on the device, so send more than it shows.
        take: 20,
      });
    });
  }
}
