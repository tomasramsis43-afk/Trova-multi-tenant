import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthzService } from '../authz/authz.service.js';
import { PermissionGuard } from '../authz/permission.guard.js';
import { attachmentControllers } from './attachments.controller.js';
import { AttachmentsService } from './attachments.service.js';
import { AttachmentStorage, DatabaseStorage } from './storage.js';

@Module({
  imports: [AuthModule],
  controllers: attachmentControllers,
  providers: [
    AttachmentsService,
    { provide: AttachmentStorage, useClass: DatabaseStorage },
    AuthzService,
    PermissionGuard,
  ],
})
export class AttachmentsModule {}
