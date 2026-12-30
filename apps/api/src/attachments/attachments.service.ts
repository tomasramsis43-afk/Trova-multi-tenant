import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { writeAudit } from '../common/audit.js';
import { ENV, type Env } from '../config/env.js';
import { sniffImage } from '../website/image.service.js';
import { AttachmentStorage } from './storage.js';

export const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_PER_DOCUMENT = 20;

export type ParentType =
  | 'purchase_invoice'
  | 'expense'
  | 'journal'
  | 'employee'
  | 'maintenance_order'
  | 'clinic_order'
  | 'clinic_approval'
  | 'site_log'
  | 'bank_guarantee'
  | 'clinic_consent'
  | 'clinic_device_event'
  | 'rental_out'
  | 'rental_in'
  | 'trip_delivery';

/** A file name there can say what is wrong with a patient: it stays out of the audit log. */
const named = (parentType: ParentType, fileName: string) =>
  parentType.startsWith('clinic_') ? {} : { fileName };

export interface Ctx {
  tenantId: string;
  userId: string;
}

const EXTENSIONS = {
  'application/pdf': ['pdf'],
  'image/png': ['png'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/webp': ['webp'],
} as const;

/** The type comes from the bytes, never from the name or from what the sender says. */
export function sniffAttachment(b: Buffer): keyof typeof EXTENSIONS | null {
  return b.toString('latin1', 0, 5) === '%PDF-' ? 'application/pdf' : sniffImage(b);
}

/** A bare name whose ending agrees with the content, so it opens as what it is. */
export function safeName(name: string, type: keyof typeof EXTENSIONS): string {
  const base = (name.split(/[\\/]/).pop() ?? '')
    // Control and direction characters could disguise the ending.
    .replace(/[\p{Cc}\p{Cf}"<>:|?*]/gu, '')
    .replace(/^\.+/, '')
    .trim()
    .slice(-150);
  const endings: readonly string[] = EXTENSIONS[type];
  const ending = base.includes('.') ? base.split('.').pop()!.toLowerCase() : '';
  return endings.includes(ending) ? base : `${base || 'file'}.${endings[0]}`;
}

@Injectable()
export class AttachmentsService {
  constructor(
    private readonly storage: AttachmentStorage,
    @Inject(ENV) private readonly env: Env,
  ) {}

  list(
    tx: TenantTx,
    parentType: ParentType,
    parentId: string,
  ): Promise<
    { id: string; fileName: string; contentType: string; size: number; createdAt: Date }[]
  > {
    return tx.attachment.findMany({
      where: { parentType, parentId },
      select: { id: true, fileName: true, contentType: true, size: true, createdAt: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  async add(
    tx: TenantTx,
    ctx: Ctx,
    parentType: ParentType,
    parentId: string,
    input: { fileName: string; data: string },
  ): Promise<{ id: string }> {
    const bytes = Buffer.from(input.data, 'base64');
    if (bytes.length > MAX_FILE_BYTES) {
      throw new BadRequestException({ code: 'ATTACHMENT_TOO_LARGE' });
    }
    const contentType = sniffAttachment(bytes);
    if (!contentType) throw new BadRequestException({ code: 'ATTACHMENT_TYPE' });
    // One upload at a time per company, so two cannot slip under the cap together.
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`attachments:${ctx.tenantId}`}, 0))`;
    if ((await tx.attachment.count({ where: { parentType, parentId } })) >= MAX_PER_DOCUMENT) {
      throw new ConflictException({ code: 'TOO_MANY_ATTACHMENTS' });
    }
    const { _sum } = await tx.attachment.aggregate({ _sum: { size: true } });
    if ((_sum.size ?? 0) + bytes.length > this.env.ATTACHMENTS_COMPANY_MAX_BYTES) {
      throw new ConflictException({ code: 'ATTACHMENTS_FULL' });
    }
    const fileName = safeName(input.fileName, contentType);
    const file = await tx.attachment.create({
      data: {
        tenantId: ctx.tenantId,
        parentType,
        parentId,
        fileName,
        contentType,
        size: bytes.length,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await this.storage.put(tx, ctx.tenantId, file.id, bytes);
    await this.audit(tx, ctx, 'attachment.add', file.id, {
      parentType,
      parentId,
      ...named(parentType, fileName),
    });
    return file;
  }

  async read(tx: TenantTx, parentType: ParentType, parentId: string, id: string) {
    const file = await this.find(tx, parentType, parentId, id);
    const bytes = await this.storage.get(tx, id);
    if (!bytes) throw new NotFoundException({ code: 'ATTACHMENT_NOT_FOUND' });
    return { ...file, bytes };
  }

  async remove(
    tx: TenantTx,
    ctx: Ctx,
    parentType: ParentType,
    parentId: string,
    id: string,
  ): Promise<void> {
    const { fileName } = await this.find(tx, parentType, parentId, id);
    await tx.attachment.deleteMany({ where: { id } });
    await this.audit(tx, ctx, 'attachment.delete', id, {
      parentType,
      parentId,
      ...named(parentType, fileName),
    });
  }

  private async find(tx: TenantTx, parentType: ParentType, parentId: string, id: string) {
    const file = await tx.attachment.findFirst({
      where: { id, parentType, parentId },
      select: { fileName: true, contentType: true },
    });
    if (!file) throw new NotFoundException({ code: 'ATTACHMENT_NOT_FOUND' });
    return file;
  }

  private audit(tx: TenantTx, ctx: Ctx, action: string, entityId: string, after: object) {
    return writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action,
      entity: 'attachment',
      entityId,
      after: after as Record<string, string>,
    });
  }
}
