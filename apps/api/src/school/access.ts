// Which classes a member may open. Who holds `school.classes.view_all` sees every class (of the
// branch the role is for); anyone else sees the classes their teacher record is given: as class
// teacher or in the timetable. A member with no teacher record sees none.
import { NotFoundException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { AuthzService } from '../authz/authz.service.js';
import type { AuthzRequest } from '../authz/permission.guard.js';

const ALL = 'school.classes.view_all';

export interface Classes {
  /** Every class of the company. */
  all: boolean;
  sees(group: { id: string; branchId: string }): boolean;
}

export async function classesOf(tx: TenantTx, req: AuthzRequest): Promise<Classes> {
  const grants = req.grants!;
  if (AuthzService.allows(grants, ALL)) return { all: true, sees: () => true };
  const teacher = await tx.scTeacher.findFirst({
    where: { userId: req.auth!.userId, isActive: true },
    select: { id: true },
  });
  const mine = new Set<string>();
  if (teacher) {
    const given = await tx.scGroup.findMany({
      where: { teacherId: teacher.id },
      select: { id: true },
    });
    const taught = await tx.scPeriod.findMany({
      where: { teacherId: teacher.id },
      select: { groupId: true },
    });
    for (const g of given) mine.add(g.id);
    for (const p of taught) mine.add(p.groupId);
  }
  return {
    all: false,
    sees: (g) => mine.has(g.id) || AuthzService.allows(grants, ALL, g.branchId),
  };
}

/** A class the member may not open answers like one that does not exist. */
export async function requireClass(tx: TenantTx, req: AuthzRequest, groupId: string) {
  const classes = await classesOf(tx, req);
  if (classes.all) return;
  const group = await tx.scGroup.findUnique({
    where: { id: groupId },
    select: { id: true, branchId: true },
  });
  if (!group || !classes.sees(group)) throw new NotFoundException({ code: 'GROUP_NOT_FOUND' });
}
