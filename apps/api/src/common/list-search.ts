import { z } from 'zod';

/** Finding one document in a long list: part of its number, and the days it falls between. */
export const searchFields = {
  number: z.string().trim().max(40).optional(),
  from: z.string().date().optional(),
  to: z.string().date().optional(),
};

export function searchWhere(q: { number?: string; from?: string; to?: string }) {
  return {
    ...(q.number ? { number: { contains: q.number, mode: 'insensitive' as const } } : {}),
    ...(q.from || q.to
      ? {
          date: {
            ...(q.from ? { gte: new Date(q.from) } : {}),
            ...(q.to ? { lte: new Date(q.to) } : {}),
          },
        }
      : {}),
  };
}
