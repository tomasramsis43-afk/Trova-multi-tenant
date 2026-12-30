// The school's settings and the rules that read them.
import type { TenantTx } from '@trova/db';
import { compare, currencyDecimals, div, mul } from '@trova/money';

/** Classes starting within this of each other are taken to be of the same school year. */
const SAME_YEAR_DAYS = 183;

export interface SettingsInput {
  siblingDiscount: string;
  excellentFrom: number;
  veryGoodFrom: number;
  goodFrom: number;
  passFrom: number;
}

const DEFAULTS: SettingsInput = {
  siblingDiscount: '0',
  excellentFrom: 90,
  veryGoodFrom: 80,
  goodFrom: 65,
  passFrom: 50,
};

export async function settingsOf(tx: TenantTx): Promise<SettingsInput> {
  const s = await tx.scSettings.findFirst();
  if (!s) return { ...DEFAULTS };
  return {
    siblingDiscount: s.siblingDiscount.toFixed(),
    excellentFrom: s.excellentFrom,
    veryGoodFrom: s.veryGoodFrom,
    goodFrom: s.goodFrom,
    passFrom: s.passFrom,
  };
}

/**
 * The other children of the same guardian who hold a place in a class of the same school year,
 * and the discount their brother or sister is due on a fee.
 */
export async function siblingsOf(
  tx: TenantTx,
  student: { id: string; customerId: string },
  group: { startsOn: Date },
  total: string,
): Promise<{ names: string[]; percent: string; discount: string }> {
  const { siblingDiscount } = await settingsOf(tx);
  const none = { names: [], percent: siblingDiscount, discount: '0' };
  if (compare(siblingDiscount, '0') <= 0) return none;
  const others = await tx.scStudent.findMany({
    where: { customerId: student.customerId, id: { not: student.id } },
    select: { id: true, name: true },
  });
  if (!others.length) return none;
  const places = await tx.scEnrollment.findMany({
    where: { studentId: { in: others.map((o) => o.id) }, status: 'active' },
    select: { studentId: true, groupId: true },
  });
  const near = new Set(
    (
      await tx.scGroup.findMany({
        where: {
          id: { in: places.map((p) => p.groupId) },
          kind: 'class',
          startsOn: {
            gte: new Date(group.startsOn.getTime() - SAME_YEAR_DAYS * 86_400_000),
            lte: new Date(group.startsOn.getTime() + SAME_YEAR_DAYS * 86_400_000),
          },
        },
        select: { id: true },
      })
    ).map((g) => g.id),
  );
  const enrolled = new Set(places.filter((p) => near.has(p.groupId)).map((p) => p.studentId));
  const names = others.filter((o) => enrolled.has(o.id)).map((o) => o.name);
  if (!names.length) return none;
  const { baseCurrency } = await tx.tenant.findFirstOrThrow({ select: { baseCurrency: true } });
  const off = div(mul(total, siblingDiscount), '100', currencyDecimals(baseCurrency));
  return { names, percent: siblingDiscount, discount: off };
}

export function markName(percent: number, s: SettingsInput): string {
  if (percent >= s.excellentFrom) return 'ممتاز';
  if (percent >= s.veryGoodFrom) return 'جيد جدًا';
  if (percent >= s.goodFrom) return 'جيد';
  if (percent >= s.passFrom) return 'مقبول';
  return 'دون مستوى النجاح';
}
