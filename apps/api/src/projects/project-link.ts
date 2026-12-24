import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import type { LineInput } from '../accounting/journal.service.js';
import { AuthzService, type Grants } from '../authz/authz.service.js';
import type { AuthzRequest } from '../authz/permission.guard.js';

// What sales, purchases and inventory need of projects. Plain functions, so that they import
// no module and no service of this one.

/** A document that names a project takes the Projects app and the right to see it. */
export function requireProjectAccess(
  req: AuthzRequest,
  projectId: string | null | undefined,
): void {
  if (!projectId) return;
  if (!req.access!.modules.has('projects')) {
    throw new ForbiddenException({ code: 'MODULE_DISABLED', module: 'projects' });
  }
  if (!AuthzService.allows(req.grants!, 'projects.projects.view')) {
    throw new ForbiddenException({
      code: 'PERMISSION_DENIED',
      permission: 'projects.projects.view',
    });
  }
}

/**
 * Whether the caller is shown this project: with `projects.projects.view_all` any, otherwise their
 * own. A branch user needs the right to see projects at all.
 */
export async function seesProject(tx: TenantTx, req: AuthzRequest, id: string): Promise<boolean> {
  if (
    // Unset on a company-wide route, where no branch holder gets in.
    req.branchScope?.kind === 'branches' &&
    !AuthzService.allows(req.grants!, 'projects.projects.view')
  ) {
    return false;
  }
  const scope = projectScope(req.grants!, req.auth!.userId);
  return (await tx.project.count({ where: { AND: [{ id }, scope] } })) > 0;
}

/** A document's project as the caller may be told it. */
export async function shownProject(
  tx: TenantTx,
  req: AuthzRequest,
  projectId: string | null,
): Promise<string | null> {
  return projectId && (await seesProject(tx, req, projectId)) ? projectId : null;
}

/**
 * The body of a document as it may be written. `was` is the project the document, or the one it
 * comes from, already names. For who is not shown that one, sending none means "as it is", not
 * "take it off"; naming any other project they are not shown answers as a missing one.
 */
export async function guardProject<T extends { projectId?: string | null }>(
  tx: TenantTx,
  req: AuthzRequest,
  body: T,
  was?: string | null,
): Promise<T> {
  const { projectId } = body;
  if (projectId && projectId !== was && !(await seesProject(tx, req, projectId))) {
    throw new BadRequestException({ code: 'PROJECT_NOT_FOUND' });
  }
  return projectId === null && was && !(await seesProject(tx, req, was))
    ? { ...body, projectId: undefined }
    : body;
}

export const isClosed = (status: string): boolean => status === 'done' || status === 'cancelled';

/**
 * Checks the project a document is about to name. `was` is what it, or the document it comes
 * from, already names: keeping that stays possible after the project is closed. Sales documents
 * give their customer. The share lock holds off a change of customer or a delete meanwhile.
 */
export async function checkProject(
  tx: TenantTx,
  projectId: string | null | undefined,
  opts: { customerId?: string; was?: string | null } = {},
): Promise<void> {
  if (!projectId) return;
  await tx.$executeRaw`SELECT 1 FROM projects WHERE id = ${projectId}::uuid FOR SHARE`;
  const project = await tx.project.findUnique({
    where: { id: projectId },
    select: { status: true, customerId: true },
  });
  if (!project) throw new BadRequestException({ code: 'PROJECT_NOT_FOUND' });
  if (projectId !== opts.was && isClosed(project.status)) {
    throw new ConflictException({ code: 'PROJECT_CLOSED' });
  }
  if (opts.customerId && project.customerId && project.customerId !== opts.customerId) {
    throw new ConflictException({ code: 'PROJECT_CUSTOMER_MISMATCH' });
  }
}

/** The project of a document, as its page shows it. */
export async function projectRef(tx: TenantTx, projectId: string | null) {
  if (!projectId) return null;
  return tx.project.findUnique({
    where: { id: projectId },
    select: { id: true, code: true, name: true },
  });
}

/**
 * Puts the project's cost centre on the revenue and expense lines of a journal entry. Other
 * accounts, and lines that already have a cost centre, stay as they are.
 */
export async function tagProject(
  tx: TenantTx,
  lines: LineInput[],
  projectId: string | null | undefined,
): Promise<void> {
  if (!projectId) return;
  const { costCenterId } = await tx.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { costCenterId: true },
  });
  const result = new Set(
    (
      await tx.account.findMany({
        where: { id: { in: lines.map((l) => l.accountId) }, type: { in: ['revenue', 'expense'] } },
        select: { id: true },
      })
    ).map((a) => a.id),
  );
  for (const line of lines) {
    if (result.has(line.accountId)) line.costCenterId ??= costCenterId;
  }
}

/**
 * The projects the caller sees. Without `projects.projects.view_all`: those they manage, made
 * or have a task in.
 */
export function projectScope(grants: Grants, userId: string): Prisma.ProjectWhereInput {
  return AuthzService.allows(grants, 'projects.projects.view_all')
    ? {}
    : {
        OR: [
          { managerId: userId },
          { createdBy: userId },
          { tasks: { some: { assigneeId: userId } } },
        ],
      };
}

/** Somebody else's project answers as a missing one. */
export async function expectSeenProject(
  tx: TenantTx,
  scope: Prisma.ProjectWhereInput,
  id: string,
): Promise<void> {
  if (!(await tx.project.count({ where: { AND: [{ id }, scope] } }))) {
    throw new NotFoundException({ code: 'PROJECT_NOT_FOUND' });
  }
}
