import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import type { LineInput } from '../accounting/journal.service.js';
import { AuthzService } from '../authz/authz.service.js';
import type { AuthzRequest } from '../authz/permission.guard.js';
import type { BranchScope } from '../authz/branch-scope.js';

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

/** A branch user without the right to see projects is told nothing of a document's project. */
export const projectHidden = (req: AuthzRequest, scope: BranchScope): boolean =>
  scope.kind === 'branches' && !AuthzService.allows(req.grants!, 'projects.projects.view');

/** For who is not shown the project, sending none means "as it is", not "take it off". */
export function keepHiddenProject<T extends { projectId?: string | null }>(
  req: AuthzRequest,
  scope: BranchScope,
  body: T,
): T {
  return body.projectId === null && projectHidden(req, scope)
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
