import type { Prisma } from '@trova/db';

/** Contracts still in force on a day, or later: an early end counts from its own date. */
export const runsOnOrAfter = (day: Date): Prisma.MaintContractWhereInput => ({
  OR: [{ endedOn: null, endDate: { gte: day } }, { endedOn: { gte: day } }],
});

/** The contract that covers this customer's device on that day. */
export const coveringContract = (
  equipmentId: string,
  customerId: string,
  day: Date,
): Prisma.MaintContractWhereInput => ({
  customerId,
  startDate: { lte: day },
  plans: { some: { equipmentId } },
  ...runsOnOrAfter(day),
});
