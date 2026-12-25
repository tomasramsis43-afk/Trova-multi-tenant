import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { OWNER_ROLE } from '../authz/permissions.js';
import { ENV, type Env } from '../config/env.js';
import { enqueue } from '../jobs/queue.js';
import { JobWorker } from '../jobs/worker.service.js';
import { mailHtml } from '../mail/layout.js';
import { Mailer } from '../mail/mailer.js';

export interface NoticeInput {
  kind: string;
  titleAr: string;
  titleEn: string;
  bodyAr?: string;
  bodyEn?: string;
  /** In-app path such as /members. */
  link?: string;
  /** Also send an email (queued, retried). */
  email?: boolean;
}

interface EmailJob {
  to: string;
  subject: string;
  text: string;
  /** Missing on jobs queued before mails had a design. */
  html?: string;
}

export const EMAIL_QUEUE = 'email.send';

@Injectable()
export class NotifyService implements OnModuleInit {
  constructor(
    private readonly worker: JobWorker,
    private readonly mailer: Mailer,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit(): void {
    this.worker.register(EMAIL_QUEUE, async (job) => {
      const p = job.payload as EmailJob;
      await this.mailer.send({
        to: p.to,
        subject: p.subject,
        text: p.text,
        ...(p.html ? { html: p.html } : {}),
      });
    });
  }

  /** Active owners of the company (reads under the caller's context). */
  async owners(tx: TenantTx, tenantId: string): Promise<string[]> {
    const rows = await tx.membership.findMany({
      where: {
        tenantId,
        status: 'active',
        expiresAt: null,
        roles: { some: { scopeType: 'tenant', role: { key: OWNER_ROLE } } },
      },
      select: { userId: true },
    });
    return rows.map((r) => r.userId);
  }

  /** Active members whose company-wide roles give this permission, owners included. */
  async holders(tx: TenantTx, tenantId: string, permission: string): Promise<string[]> {
    const rows = await tx.membership.findMany({
      where: {
        tenantId,
        status: 'active',
        expiresAt: null,
        roles: {
          some: {
            scopeType: 'tenant',
            role: {
              OR: [{ key: OWNER_ROLE }, { permissions: { some: { permissionKey: permission } } }],
            },
          },
        },
      },
      select: { userId: true },
    });
    return rows.map((r) => r.userId);
  }

  /** In-app notice for each user, plus a queued email when asked. Same transaction as the change. */
  async notify(tx: TenantTx, tenantId: string, userIds: string[], n: NoticeInput): Promise<void> {
    const ids = [...new Set(userIds)];
    if (ids.length === 0) return;
    // A plain query string is allowed, to open a page on one of its tabs.
    if (n.link !== undefined && !/^\/[A-Za-z0-9/_-]*(\?[A-Za-z0-9=&_-]*)?$/.test(n.link)) {
      throw new Error('Notification links must be in-app paths');
    }
    await tx.notification.createMany({
      data: ids.map((userId) => ({
        tenantId,
        userId,
        kind: n.kind,
        titleAr: n.titleAr,
        titleEn: n.titleEn,
        bodyAr: n.bodyAr ?? null,
        bodyEn: n.bodyEn ?? null,
        link: n.link ?? null,
      })),
    });
    if (!n.email) return;
    const [tenant, users] = await Promise.all([
      tx.tenant.findUnique({ where: { id: tenantId }, select: { defaultLocale: true } }),
      tx.user.findMany({ where: { id: { in: ids }, status: 'active' }, select: { email: true } }),
    ]);
    const ar = (tenant?.defaultLocale ?? 'ar') === 'ar';
    const body = ar ? n.bodyAr : n.bodyEn;
    const url = n.link ? `${this.env.WEB_ORIGIN}${n.link}` : this.env.WEB_ORIGIN;
    const title = ar ? n.titleAr : n.titleEn;
    const html = mailHtml({
      locale: ar ? 'ar' : 'en',
      origin: this.env.WEB_ORIGIN,
      heading: title,
      body,
      button: n.link ? { label: ar ? 'فتح في Trova' : 'Open in Trova', url } : undefined,
      closing: ar
        ? 'وصلتك هذه الرسالة لأن لك حسابًا في Trova.'
        : 'You got this message because you have a Trova account.',
    });
    for (const u of users) {
      const job: EmailJob = {
        to: u.email,
        subject: `Trova: ${title}`,
        text: `${title}\n\n${body ? `${body}\n\n` : ''}${url}`,
        html,
      };
      await enqueue(tx, EMAIL_QUEUE, { ...job });
    }
  }
}
