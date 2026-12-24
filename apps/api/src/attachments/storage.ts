import { Injectable } from '@nestjs/common';
import type { TenantTx } from '@trova/db';

/**
 * Where the bytes of attachments live. Calls run inside the transaction that writes or reads the
 * attachment's description. Deleting the description removes database bytes with it; a store
 * outside the database will need a delete here too.
 */
export abstract class AttachmentStorage {
  abstract put(tx: TenantTx, tenantId: string, id: string, bytes: Uint8Array): Promise<void>;
  abstract get(tx: TenantTx, id: string): Promise<Uint8Array | null>;
}

@Injectable()
export class DatabaseStorage extends AttachmentStorage {
  async put(tx: TenantTx, tenantId: string, id: string, bytes: Uint8Array): Promise<void> {
    await tx.attachmentBlob.createMany({
      data: [{ tenantId, attachmentId: id, bytes: new Uint8Array(bytes) }],
    });
  }

  async get(tx: TenantTx, id: string): Promise<Uint8Array | null> {
    const row = await tx.attachmentBlob.findFirst({
      where: { attachmentId: id },
      select: { bytes: true },
    });
    return row?.bytes ?? null;
  }
}
