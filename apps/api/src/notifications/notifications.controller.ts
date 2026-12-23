import {
  Controller,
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
import { SessionGuard } from '../auth/session.guard.js';
import {
  AllowWhenInactive,
  PermissionGuard,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';

const ListQuery = z.strictObject({
  unread: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

export interface NotificationView {
  id: string;
  kind: string;
  titleAr: string;
  titleEn: string;
  bodyAr: string | null;
  bodyEn: string | null;
  link: string | null;
  readAt: Date | null;
  createdAt: Date;
}

/** The signed-in user's own notices in the active company. */
@Controller('notifications')
@UseGuards(SessionGuard, PermissionGuard)
export class NotificationsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>,
  ): Promise<{ unreadCount: number; items: NotificationView[] }> {
    return this.prisma.forContext(
      { tenantId: req.auth!.tenantId!, userId: req.auth!.userId },
      async (tx) => {
        const [unreadCount, items] = await Promise.all([
          tx.notification.count({ where: { readAt: null } }),
          tx.notification.findMany({
            where: q.unread === 'true' ? { readAt: null } : {},
            select: {
              id: true,
              kind: true,
              titleAr: true,
              titleEn: true,
              bodyAr: true,
              bodyEn: true,
              link: true,
              readAt: true,
              createdAt: true,
            },
            orderBy: { createdAt: 'desc' },
            take: q.limit,
          }),
        ]);
        return { unreadCount, items };
      },
    );
  }

  @Post(':id/read')
  @HttpCode(204)
  @AllowWhenInactive()
  async read(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    const n = await this.prisma.forContext(
      { tenantId: req.auth!.tenantId!, userId: req.auth!.userId },
      (tx) =>
        tx.notification.updateMany({ where: { id, readAt: null }, data: { readAt: new Date() } }),
    );
    if (n.count === 0) {
      const exists = await this.prisma.forContext(
        { tenantId: req.auth!.tenantId!, userId: req.auth!.userId },
        (tx) => tx.notification.count({ where: { id } }),
      );
      if (exists === 0) throw new NotFoundException({ code: 'NOTIFICATION_NOT_FOUND' });
    }
  }

  @Post('read-all')
  @HttpCode(200)
  @AllowWhenInactive()
  async readAll(@Req() req: AuthzRequest): Promise<{ marked: number }> {
    const n = await this.prisma.forContext(
      { tenantId: req.auth!.tenantId!, userId: req.auth!.userId },
      (tx) => tx.notification.updateMany({ where: { readAt: null }, data: { readAt: new Date() } }),
    );
    return { marked: n.count };
  }
}
