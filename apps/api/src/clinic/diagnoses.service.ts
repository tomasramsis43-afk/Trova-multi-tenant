import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type TenantTx } from '@trova/db';
import { z } from 'zod';
import { fold, text as cell } from '../imports/normalize.js';
import { audit, text, type Ctx } from './common.js';
import {
  builtIn,
  isCode,
  normaliseCode,
  searchBuiltIn,
  wordsOf,
  type Code,
} from './diagnosis-codes.js';

/** The diagnoses of a visit or of one stage of a stay, as a screen sends them: the whole list. */
export const DiagnosisList = z
  .array(
    z.strictObject({
      code: text(20).nullable().optional(),
      name: text(200).nullable().optional(),
      kind: z.enum(['principal', 'secondary']).optional(),
      certainty: z.enum(['confirmed', 'provisional']).optional(),
    }),
  )
  .max(30);
export type DiagnosisInput = z.infer<typeof DiagnosisList>[number];

export type Stage = 'admission' | 'discharge';
export type DiagnosisTarget = { visitId: string } | { admissionId: string; stage: Stage };

type Saved = Prisma.ClinicDiagnosisGetPayload<object>;
export const diagnosisView = (d: Saved) => ({
  code: d.code,
  name: d.name,
  kind: d.kind,
  certainty: d.certainty,
});
export const byPosition = { orderBy: { position: 'asc' } } as const;

/** One principal: the one marked, or the first when none is. */
export function ranked(list: DiagnosisInput[]) {
  const marked = list.filter((d) => d.kind === 'principal').length;
  if (marked > 1) throw new ConflictException({ code: 'DIAGNOSIS_TWO_PRINCIPAL' });
  return list.map((d, i) => ({
    ...d,
    kind: d.kind ?? (i === 0 && !marked ? ('principal' as const) : ('secondary' as const)),
    certainty: d.certainty ?? ('confirmed' as const),
  }));
}

/** The code as it is written, or a refusal when it is not shaped like one. */
export function writtenCode(code: string | null | undefined): string | null {
  if (!code) return null;
  const v = normaliseCode(code);
  if (!isCode(v)) throw new BadRequestException({ code: 'DIAGNOSIS_CODE_INVALID', value: code });
  return v;
}

/** Arabic marks and the tatweel are dropped; hamza, taa marbuta and alef maqsura are folded. */
const FROM = `إأآٱىة${String.fromCharCode(...Array.from({ length: 21 }, (_, i) => 0x64b + i))}\u0670\u0640`;
const TO = 'اااايه';
const folded = (column: Prisma.Sql) =>
  Prisma.sql`regexp_replace(translate(lower(coalesce(${column}, '')), ${FROM}, ${TO}), '[[:space:]_-]+', ' ', 'g')`;

export interface OwnRow {
  id: string;
  code: string;
  nameAr: string | null;
  nameEn: string | null;
  isActive: boolean;
}

const COLUMNS = Prisma.sql`id, code, name_ar AS "nameAr", name_en AS "nameEn", is_active AS "isActive"`;

const matching = (q: string) =>
  Prisma.sql`(starts_with(code, ${normaliseCode(q)})
    OR ${Prisma.join(
      wordsOf(q).map(
        (w) =>
          Prisma.sql`strpos(${folded(Prisma.sql`concat_ws(' ', name_ar, name_en)`)}, ${w}) > 0`,
      ),
      ' AND ',
    )})`;

export interface CodeRow {
  code: string;
  nameAr?: string | null;
  nameEn?: string | null;
}

/** Coded diagnoses: the facility's list beside the built-in one, and what a file says. */
@Injectable()
export class DiagnosesService {
  /** The facility's own first; a code it holds is shown its way, or hidden when stopped. */
  async search(tx: TenantTx, q: string) {
    if (!fold(q)) return [];
    const view = (c: Code, own: boolean) => ({
      code: c.code,
      nameAr: c.nameAr,
      nameEn: c.nameEn,
      own,
    });
    const own = await tx.$queryRaw<OwnRow[]>`
      SELECT ${COLUMNS} FROM clinic_diagnosis_codes
       WHERE is_active AND ${matching(q)} ORDER BY code LIMIT 20`;
    const found = own.map((c) => view(c, true));
    const rest = searchBuiltIn(q).filter((c) => !own.some((o) => o.code === c.code));
    const taken = new Map(
      (
        await tx.clinicDiagnosisCode.findMany({
          where: { code: { in: rest.map((c) => c.code) } },
        })
      ).map((c) => [c.code, c]),
    );
    for (const c of rest) {
      if (found.length >= 20) break;
      const mine = taken.get(c.code);
      if (!mine) found.push(view(c, false));
      else if (mine.isActive) found.push(view(mine, true));
    }
    return found;
  }

  async list(tx: TenantTx, query: { q?: string; limit: number; offset: number }) {
    const where = query.q && fold(query.q) ? matching(query.q) : Prisma.sql`true`;
    const [rows, count] = await Promise.all([
      tx.$queryRaw<OwnRow[]>`
        SELECT ${COLUMNS} FROM clinic_diagnosis_codes WHERE ${where}
         ORDER BY code LIMIT ${query.limit} OFFSET ${query.offset}`,
      tx.$queryRaw<{ total: number }[]>`
        SELECT count(*)::int AS total FROM clinic_diagnosis_codes WHERE ${where}`,
    ]);
    return { total: count[0]!.total, rows };
  }

  /** Added or renamed by code, in one statement; a stopped code stays stopped. */
  async import(tx: TenantTx, ctx: Ctx, rows: CodeRow[]) {
    const refused: { row: number; code: string; reason: string }[] = [];
    const good = new Map<string, { ar: string | null; en: string | null }>();
    rows.forEach((r, row) => {
      const code = normaliseCode(r.code);
      const ar = cell(r.nameAr ?? undefined);
      const en = cell(r.nameEn ?? undefined);
      const reason = !isCode(code)
        ? 'CODE_INVALID'
        : !ar && !en
          ? 'NAME_REQUIRED'
          : Math.max(ar?.length ?? 0, en?.length ?? 0) > 200
            ? 'NAME_TOO_LONG'
            : good.has(code)
              ? 'CODE_REPEATED'
              : null;
      if (reason) refused.push({ row, code: r.code, reason });
      else good.set(code, { ar, en });
    });
    const values = [...good.values()];
    const written = good.size
      ? await tx.$queryRaw<{ created: boolean }[]>`
          INSERT INTO clinic_diagnosis_codes AS c (id, tenant_id, code, name_ar, name_en)
          SELECT gen_random_uuid(), ${ctx.tenantId}::uuid, x.code, x.ar, x.en
            FROM unnest(${[...good.keys()]}::text[], ${values.map((v) => v.ar)}::text[],
                        ${values.map((v) => v.en)}::text[]) AS x(code, ar, en)
          ON CONFLICT (tenant_id, code) DO UPDATE
             SET name_ar = coalesce(excluded.name_ar, c.name_ar),
                 name_en = coalesce(excluded.name_en, c.name_en)
          RETURNING (xmax = 0) AS created`
      : [];
    const created = written.filter((w) => w.created).length;
    const result = { created, updated: written.length - created, refused };
    await audit(tx, ctx, 'diagnosis_codes.import', 'tenant', ctx.tenantId, {
      created: result.created,
      updated: result.updated,
      refused: refused.length,
    });
    return result;
  }

  async update(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: { nameAr?: string | null; nameEn?: string | null; isActive?: boolean },
  ): Promise<void> {
    const old = await tx.clinicDiagnosisCode.findUnique({ where: { id } });
    if (!old) throw new NotFoundException({ code: 'DIAGNOSIS_CODE_NOT_FOUND' });
    const next = { ...old, ...input };
    if (!next.nameAr && !next.nameEn) {
      throw new BadRequestException({ code: 'DIAGNOSIS_NAME_REQUIRED' });
    }
    await tx.clinicDiagnosisCode.update({ where: { id }, data: input });
    await audit(tx, ctx, 'diagnosis_code.update', 'clinic_diagnosis_code', id);
  }

  /**
   * Replaces the list of one place. A name stays as it was when its code was chosen; a new code
   * takes the facility's name, then the built-in one; an unknown one keeps what was typed.
   */
  async replace(
    tx: TenantTx,
    ctx: Ctx,
    target: DiagnosisTarget,
    list: DiagnosisInput[],
  ): Promise<void> {
    const sent = ranked(list).map((d) => ({ ...d, code: writtenCode(d.code) }));
    const codes = sent.flatMap((d) => d.code ?? []);
    if (new Set(codes).size !== codes.length) {
      throw new ConflictException({ code: 'DIAGNOSIS_REPEATED' });
    }
    const where =
      'visitId' in target
        ? { visitId: target.visitId }
        : { admissionId: target.admissionId, stage: target.stage };
    const saved = new Map(
      (await tx.clinicDiagnosis.findMany({ where })).map((d) => [d.code, d.name]),
    );
    const own = new Map(
      (await tx.clinicDiagnosisCode.findMany({ where: { code: { in: codes } } })).map((c) => [
        c.code,
        c,
      ]),
    );
    const data = sent.map((d, position) => {
      const known = d.code ? (own.get(d.code) ?? builtIn.get(d.code)) : undefined;
      const name =
        (d.code ? (saved.get(d.code) ?? known?.nameAr ?? known?.nameEn) : null) ?? d.name;
      if (!name) throw new BadRequestException({ code: 'DIAGNOSIS_NAME_REQUIRED' });
      return {
        ...where,
        tenantId: ctx.tenantId,
        code: d.code,
        name,
        kind: d.kind,
        certainty: d.certainty,
        position,
        createdBy: ctx.userId,
      };
    });
    await tx.clinicDiagnosis.deleteMany({ where });
    await tx.clinicDiagnosis.createMany({ data });
  }

  /** One stage of a stay; open after the discharge too, as summaries are often finished later. */
  async saveStay(
    tx: TenantTx,
    ctx: Ctx,
    admissionId: string,
    stage: Stage,
    list: DiagnosisInput[],
  ): Promise<void> {
    await tx.$executeRaw`SELECT 1 FROM clinic_admissions WHERE id = ${admissionId}::uuid FOR UPDATE`;
    const a = await tx.clinicAdmission.findUnique({
      where: { id: admissionId },
      select: { status: true },
    });
    if (!a) throw new NotFoundException({ code: 'ADMISSION_NOT_FOUND' });
    if (a.status === 'cancelled') throw new ConflictException({ code: 'ADMISSION_CLOSED' });
    await this.replace(tx, ctx, { admissionId, stage }, list);
    await audit(tx, ctx, 'admission.diagnoses', 'clinic_admission', admissionId, { stage });
  }
}
