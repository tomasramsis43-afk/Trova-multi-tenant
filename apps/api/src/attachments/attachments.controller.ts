import {
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UseGuards,
  type Type,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { SessionGuard } from '../auth/session.guard.js';
import { AuthzService } from '../authz/authz.service.js';
import { CLINIC_STAFF } from '../clinic/common.js';
import { BranchScoped, branchScope, branchWhere } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireAnyPermission,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { writeAudit } from '../common/audit.js';
import { PrismaService } from '../database/prisma.service.js';
import { expectVisible, lockOrder } from '../maintenance/orders.service.js';
import { expectSeenProject, projectScope } from '../projects/project-link.js';
import { lockOpen } from '../projects/projects.service.js';
import { AttachmentsService, type ParentType } from './attachments.service.js';

const UploadBody = z.strictObject({
  fileName: z.string().min(1).max(300),
  /** Base64 of at most 2 MB. */
  data: z
    .string()
    .min(1)
    .max(2_800_000)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/),
});

/** `delete` names the file that is to go. */
type Action = 'read' | 'add' | { delete: string };

interface Parent {
  type: ParentType;
  path: string;
  module: string;
  /** Left out: decided per record, as the document's own routes do. */
  view?: string;
  /** Where several roles read the files: any one of these. */
  viewAny?: [string, ...string[]];
  write?: string;
  /** Where several roles add and remove: any one of these. */
  writeAny?: [string, ...string[]];
  branches?: boolean;
  /** Throws unless the caller reaches the document, and may do this with its files. */
  check(tx: TenantTx, req: AuthzRequest, id: string, action: Action): Promise<void>;
}

const missing = () => new NotFoundException({ code: 'DOCUMENT_NOT_FOUND' });
const found = (n: number) => {
  if (!n) throw missing();
};

const PARENTS: Parent[] = [
  {
    type: 'purchase_invoice',
    path: 'purchase-invoices',
    module: 'purchases',
    view: 'purchases.invoices.view',
    write: 'purchases.invoices.create',
    branches: true,
    check: async (tx, req, id) =>
      found(await tx.purchaseInvoice.count({ where: { id, ...branchWhere(branchScope(req)) } })),
  },
  {
    type: 'expense',
    path: 'expenses',
    module: 'accounting',
    view: 'accounting.journal.view',
    write: 'accounting.journal.post',
    check: async (tx, _req, id) => found(await tx.expenseVoucher.count({ where: { entryId: id } })),
  },
  {
    type: 'journal',
    path: 'journal',
    module: 'accounting',
    view: 'accounting.journal.view',
    write: 'accounting.journal.create',
    check: async (tx, _req, id) => found(await tx.journalEntry.count({ where: { id } })),
  },
  {
    type: 'employee',
    path: 'employees',
    module: 'hr',
    view: 'hr.employees.view',
    write: 'hr.employees.manage',
    check: async (tx, _req, id) => found(await tx.employee.count({ where: { id } })),
  },
  {
    type: 'clinic_order',
    path: 'clinic-orders',
    module: 'clinic',
    viewAny: ['clinic.records.view', 'clinic.lab.manage'],
    write: 'clinic.lab.manage',
    check: async (tx, req, id, action) => {
      // Locked while its files change, so that it cannot be cancelled or verified meanwhile.
      if (action !== 'read') {
        await tx.$executeRaw`SELECT 1 FROM clinic_orders WHERE id = ${id}::uuid FOR UPDATE`;
      }
      const order = await tx.clinicOrder.findUnique({
        where: { id },
        select: { status: true, verifiedAt: true, kind: true },
      });
      // A treatment service has no result, so no result files.
      if (!order || order.kind === 'service') throw missing();
      if (action === 'read') {
        // Who read results is kept.
        await writeAudit(tx, {
          tenantId: req.auth!.tenantId!,
          actorId: req.auth!.userId,
          action: 'clinic.order.view',
          entity: 'clinic_order',
          entityId: id,
          after: {},
        });
        return;
      }
      if (order.status === 'cancelled') throw new ConflictException({ code: 'ORDER_CLOSED' });
      const verify = 'clinic.lab.verify';
      if (action !== 'add' && order.verifiedAt && !AuthzService.allows(req.grants!, verify)) {
        throw new ForbiddenException({ code: 'PERMISSION_DENIED', permission: verify });
      }
    },
  },
  {
    // The insurer's written reply names what was asked for: medical records, so records only.
    type: 'clinic_approval',
    path: 'clinic-approvals',
    module: 'clinic',
    view: 'clinic.records.view',
    write: 'clinic.records.view',
    check: async (tx, req, id, action) => {
      const found = await tx.clinicApproval.findUnique({ where: { id }, select: { status: true } });
      if (!found) throw missing();
      if (action === 'read') return;
      if (!AuthzService.allows(req.grants!, 'clinic.billing.collect')) {
        throw new ForbiddenException({
          code: 'PERMISSION_DENIED',
          permission: 'clinic.billing.collect',
        });
      }
      if (found.status === 'cancelled') throw new ConflictException({ code: 'APPROVAL_CANCELLED' });
    },
  },
  {
    // The scanned signed form: part of the medical file, so it is added and never removed.
    type: 'clinic_consent',
    path: 'clinic-consents',
    module: 'clinic',
    view: 'clinic.records.view',
    write: 'clinic.records.view',
    check: async (tx, req, id, action) => {
      if (action !== 'read') {
        await tx.$executeRaw`SELECT 1 FROM clinic_consents WHERE id = ${id}::uuid FOR UPDATE`;
      }
      const consent = await tx.clinicConsent.findUnique({
        where: { id },
        select: { status: true },
      });
      if (!consent) throw missing();
      if (action === 'read') {
        await writeAudit(tx, {
          tenantId: req.auth!.tenantId!,
          actorId: req.auth!.userId,
          action: 'clinic.consent.file',
          entity: 'clinic_consent',
          entityId: id,
          after: {},
        });
        return;
      }
      const has = (key: string) => AuthzService.allows(req.grants!, key);
      if (!has('clinic.records.write') && !has('clinic.nursing.write')) {
        throw new ForbiddenException({
          code: 'PERMISSION_DENIED',
          permission: 'clinic.records.write',
        });
      }
      if (action !== 'add') throw new ConflictException({ code: 'CONSENT_FILE_KEPT' });
      // There is nothing signed to scan before the signature is recorded.
      if (consent.status === 'prepared' || consent.status === 'cancelled') {
        throw new ConflictException({ code: 'CONSENT_STATUS', status: consent.status });
      }
    },
  },
  {
    // The certificate of a device check: part of its history, so it is added and never removed.
    type: 'clinic_device_event',
    path: 'clinic-device-checks',
    module: 'clinic',
    viewAny: [...CLINIC_STAFF],
    write: 'clinic.equipment.manage',
    check: async (tx, _req, id, action) => {
      found(await tx.clinicDeviceEvent.count({ where: { id, kind: 'check' } }));
      if (typeof action === 'object') {
        throw new ConflictException({ code: 'DEVICE_FILE_KEPT' });
      }
    },
  },
  {
    // Photos of a day on site.
    type: 'site_log',
    path: 'site-logs',
    module: 'projects',
    view: 'projects.projects.view',
    writeAny: ['projects.projects.manage', 'projects.tasks.manage'],
    check: async (tx, req, id, action) => {
      const log = await tx.projectSiteLog.findUnique({
        where: { id },
        select: { projectId: true },
      });
      if (!log) throw missing();
      await expectSeenProject(tx, projectScope(req.grants!, req.auth!.userId), log.projectId);
      if (action === 'read') return;
      await lockOpen(tx, log.projectId);
      // Held while its files change, so that it cannot be deleted meanwhile.
      await tx.$executeRaw`SELECT 1 FROM project_site_logs WHERE id = ${id}::uuid FOR UPDATE`;
      if (!(await tx.projectSiteLog.count({ where: { id } }))) throw missing();
    },
  },
  {
    type: 'bank_guarantee',
    path: 'bank-guarantees',
    module: 'projects',
    view: 'projects.finance.view',
    write: 'projects.projects.manage',
    check: async (tx, req, id, action) => {
      for (const permission of ['projects.finance.view', 'projects.projects.view_all']) {
        if (!AuthzService.allows(req.grants!, permission)) {
          throw new ForbiddenException({ code: 'PERMISSION_DENIED', permission });
        }
      }
      // Held while its files change, so that it cannot be deleted meanwhile.
      if (action !== 'read') {
        await tx.$executeRaw`SELECT 1 FROM project_guarantees WHERE id = ${id}::uuid FOR UPDATE`;
      }
      found(await tx.projectGuarantee.count({ where: { id } }));
    },
  },
  // The car's state, by photo: at hand-over and at return.
  ...(['rental_out', 'rental_in'] as const).map((type): Parent => ({
    type,
    path: type === 'rental_out' ? 'rental-hand-over' : 'rental-return',
    module: 'fleet',
    view: 'fleet.rentals.view',
    writeAny: ['fleet.rentals.manage', 'fleet.collect'],
    branches: true,
    check: async (tx, req, id, action) => {
      // Held while its files change, so that the rental cannot close meanwhile.
      if (action !== 'read') {
        await tx.$executeRaw`SELECT 1 FROM fl_rentals WHERE id = ${id}::uuid FOR UPDATE`;
      }
      const rental = await tx.flRental.findFirst({
        where: { id, ...branchWhere(branchScope(req)) },
        select: { status: true },
      });
      if (!rental) throw missing();
      if (action === 'read') return;
      // Photos are evidence: taken while it happens, and not removed once it is over.
      const open =
        type === 'rental_out'
          ? rental.status === 'booked' || (rental.status === 'active' && action === 'add')
          : rental.status === 'active' || (rental.status === 'returned' && action === 'add');
      if (!open) throw new ConflictException({ code: 'PHOTOS_KEPT' });
    },
  })),
  // The signed waybill or a photo of the load as it was received.
  {
    type: 'trip_delivery',
    path: 'trip-deliveries',
    module: 'fleet',
    view: 'fleet.trips.view',
    write: 'fleet.trips.manage',
    branches: true,
    check: async (tx, req, id, action) => {
      if (action !== 'read') {
        await tx.$executeRaw`SELECT 1 FROM fl_trips WHERE id = ${id}::uuid FOR UPDATE`;
      }
      const trip = await tx.flTrip.findFirst({
        where: { id, ...branchWhere(branchScope(req)) },
        select: { status: true },
      });
      if (!trip) throw missing();
      if (action === 'read') return;
      // Proof of delivery is evidence: added on the road or after, and kept once delivered.
      if (trip.status !== 'started' && !(trip.status === 'delivered' && action === 'add')) {
        throw new ConflictException({ code: 'PHOTOS_KEPT' });
      }
    },
  },
  {
    type: 'maintenance_order',
    path: 'maintenance-orders',
    module: 'maintenance',
    // Whoever reported an order or was given it needs no permission, as on the order itself.
    check: async (tx, req, id, action) => {
      // Locked while its files change, so that it cannot be finished or given away meanwhile.
      const order =
        action === 'read'
          ? await tx.maintOrder.findUnique({ where: { id } })
          : await lockOrder(tx, id);
      if (!order) throw missing();
      const has = (key: string) => AuthzService.allows(req.grants!, key);
      const manage = has('maintenance.orders.manage');
      const userId = req.auth!.userId;
      expectVisible(order, {
        userId,
        view: manage || has('maintenance.orders.view'),
        manage,
        costs: false,
        parts: false,
      });
      if (action === 'read') return;
      const denied = () =>
        new ForbiddenException({
          code: 'PERMISSION_DENIED',
          permission: 'maintenance.orders.manage',
        });
      if (!manage && order.reportedBy !== userId && order.assigneeId !== userId) throw denied();
      // A manager removes any file at any time.
      if (manage && action !== 'add') return;
      if (order.status !== 'open' && order.status !== 'in_progress') {
        throw new ConflictException({ code: 'WRONG_STATUS', status: order.status });
      }
      if (action === 'add') return;
      const others = await tx.attachment.count({
        where: {
          id: action.delete,
          parentType: 'maintenance_order',
          parentId: id,
          createdBy: { not: userId },
        },
      });
      if (others) throw denied();
    },
  },
];

const none: MethodDecorator = () => {};

/** The same four routes for every kind of document, each behind that document's permissions. */
function controllerFor(parent: Parent): Type<unknown> {
  const view = parent.viewAny
    ? RequireAnyPermission(...parent.viewAny)
    : parent.view
      ? RequirePermission(parent.view)
      : none;
  const write = parent.writeAny
    ? RequireAnyPermission(...parent.writeAny)
    : parent.write
      ? RequirePermission(parent.write)
      : none;
  const branch = parent.branches ? BranchScoped() : none;

  @Controller(`attachments/${parent.path}`)
  @UseGuards(SessionGuard, PermissionGuard)
  @RequireModule(parent.module)
  class AttachmentsController {
    constructor(
      readonly prisma: PrismaService,
      readonly files: AttachmentsService,
    ) {}

    run<T>(
      req: AuthzRequest,
      id: string,
      action: Action,
      fn: (tx: TenantTx, ctx: { tenantId: string; userId: string }) => Promise<T>,
    ): Promise<T> {
      const ctx = { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
      return this.prisma.forContext(ctx, async (tx) => {
        await parent.check(tx, req, id, action);
        return fn(tx, ctx);
      });
    }

    @Get(':parentId')
    @view
    @branch
    list(@Req() req: AuthzRequest, @Param('parentId', new ParseUUIDPipe()) parentId: string) {
      return this.run(req, parentId, 'read', (tx) => this.files.list(tx, parent.type, parentId));
    }

    @Post(':parentId')
    @HttpCode(201)
    @write
    @branch
    add(
      @Req() req: AuthzRequest,
      @Param('parentId', new ParseUUIDPipe()) parentId: string,
      @Body(new ZodPipe(UploadBody)) body: z.infer<typeof UploadBody>,
    ) {
      return this.run(req, parentId, 'add', (tx, ctx) =>
        this.files.add(tx, ctx, parent.type, parentId, body),
      );
    }

    /** Always saved, never shown in place: a file from a user is not a page of ours. */
    @Get(':parentId/:id')
    @view
    @branch
    async download(
      @Req() req: AuthzRequest,
      @Param('parentId', new ParseUUIDPipe()) parentId: string,
      @Param('id', new ParseUUIDPipe()) id: string,
      @Res() res: Response,
    ): Promise<void> {
      const file = await this.run(req, parentId, 'read', (tx) =>
        this.files.read(tx, parent.type, parentId, id),
      );
      const encoded = encodeURIComponent(file.fileName).replace(
        /['()*]/g,
        (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
      );
      res.setHeader('Content-Type', file.contentType);
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="attachment"; filename*=UTF-8''${encoded}`,
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.setHeader('Cache-Control', 'private, no-store');
      res.end(Buffer.from(file.bytes));
    }

    @Delete(':parentId/:id')
    @HttpCode(204)
    @write
    @branch
    async remove(
      @Req() req: AuthzRequest,
      @Param('parentId', new ParseUUIDPipe()) parentId: string,
      @Param('id', new ParseUUIDPipe()) id: string,
    ): Promise<void> {
      await this.run(req, parentId, { delete: id }, (tx, ctx) =>
        this.files.remove(tx, ctx, parent.type, parentId, id),
      );
    }
  }
  return AttachmentsController;
}

export const attachmentControllers = PARENTS.map(controllerFor);
