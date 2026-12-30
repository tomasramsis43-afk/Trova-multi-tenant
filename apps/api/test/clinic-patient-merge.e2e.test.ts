/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are asserted, not typed */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { ConflictException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { answeredByDatabase } from '../src/common/sentry.filter.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { MERGE_TABLES } from '../src/clinic/patient-merge.service.js';
import { ADMIN_URL } from '../../../packages/db/test/setup-db.js';
import { app, db, get, send, useApp, type Sess } from './harness.js';
import { born, hospital, now } from './clinic-ward.js';

useApp();

/** A connection to the test database: as the owner of the tables, or as the superuser. */
async function sql<T>(superuser: boolean, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const url = new URL(superuser ? ADMIN_URL : db.migratorUrl);
  url.pathname = `/${db.name}`;
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function ward() {
  const h = await hospital();
  const doctor = await h.doctor('mona');
  const file = (id: string, s: Sess = h.c.s) => h.read(`/v1/clinic/patients/${id}`, s);
  const preview = (kept: string, from: string, s: Sess = h.c.s) =>
    h.read(`/v1/clinic/patients/${kept}/merge-preview?from=${from}`, s);
  /** The merge as the screen sends it: everything said, unless the test says otherwise. */
  const body = async (kept: string, from: string, extra: any = {}) => {
    const seen = await preview(kept, from);
    return {
      fromId: from,
      reason: 'Opened twice',
      fileNo: seen.kept.fileNo,
      version: seen.version,
      choices: Object.fromEntries(seen.choose.map((f: string) => [f, 'kept'])),
      confirm: seen.confirm,
      ...extra,
    };
  };
  const post = (kept: string, b: object, s: Sess = h.c.s) =>
    h.post(`/v1/clinic/patients/${kept}/merge`, b, s);
  const merge = async (kept: string, from: string, extra: any = {}) =>
    (await post(kept, await body(kept, from, extra)).expect(200)).body;
  const patch = (id: string, b: object) => send(h.c.s, 'patch', `/v1/clinic/patients/${id}`, b);
  const book = (patientId: string, extra: object = {}) =>
    h.post('/v1/clinic/appointments', {
      patientId,
      doctorId: doctor.id,
      date: now().date,
      ...extra,
    });
  return { h, doctor, file, preview, body, post, merge, patch, book };
}

describe('patient merge: every table that names a patient', () => {
  it('lists them all, guards each and moves each', async () => {
    await sql(false, async (c) => {
      const { rows } = await c.query<{ t: string }>(`
        SELECT conrelid::regclass::text AS t FROM pg_constraint
         WHERE confrelid = 'clinic_patients'::regclass
        UNION
        SELECT table_name FROM information_schema.columns
         WHERE table_schema = 'public' AND column_name LIKE '%patient_id%'
           -- The pharmacy's patient files are its own (pharmacy_patients), not the clinic's.
           AND table_name NOT LIKE 'pharmacy\\_patient%' AND table_name <> 'pharmacy_refills'`);
      // The merge log and a merged file name patients by their own columns, on purpose.
      const tables = rows
        .map((r) => r.t)
        .filter((t) => t !== 'clinic_patients' && t !== 'clinic_patient_merges')
        .sort();
      expect(tables).toEqual([...MERGE_TABLES].sort());
      const guarded = await c.query<{ t: string }>(
        `SELECT tgrelid::regclass::text AS t FROM pg_trigger WHERE tgname = 'guard_merged_patient'`,
      );
      expect(guarded.rows.map((r) => r.t).sort()).toEqual(tables);
      const fn = await c.query<{ s: string }>(
        `SELECT prosrc AS s FROM pg_proc WHERE proname = 'clinic_merge_patient_records'`,
      );
      for (const t of tables) expect(fn.rows[0]!.s).toContain(`'${t}'`);
      // A column that names a patient file under another name would slip past the above.
      const files = await c.query<{ t: string; col: string }>(`
        SELECT conrelid::regclass::text AS t, a.attname AS col FROM pg_constraint k
          JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY(k.conkey)
         WHERE k.confrelid = 'clinic_patients'::regclass AND a.attname <> 'tenant_id'
           AND a.attname <> 'patient_id'`);
      expect(files.rows.map((r) => `${r.t}.${r.col}`).sort()).toEqual([
        'clinic_patient_merges.kept_id',
        'clinic_patient_merges.merged_id',
        'clinic_patients.merged_into_id',
      ]);
    });
  });

  it('moves a row of every table, and keeps what each row held', async () => {
    const w = await ward();
    const kept = await w.h.patient();
    const from = await w.h.patient();
    const tenant = w.h.c.o.companyId;
    // The least row each table takes. Foreign keys and triggers are off while seeding.
    const special: Record<string, Record<string, unknown>> = {
      clinic_admissions: { status: 'discharged' },
      clinic_appointment_requests: { day_part: 'any' },
      clinic_emergencies: { status: 'cancelled', closed_at: new Date() },
      clinic_orders: { booking_id: randomUUID() },
      clinic_extra_claims: { kind: 'tests', booking_id: randomUUID(), patient_share: 7 },
      clinic_claims: { patient_share: 13 },
      clinic_medical_reports: { visit_id: randomUUID() },
      clinic_approvals: { booking_id: randomUUID() },
      clinic_consents: { booking_id: randomUUID() },
      clinic_referrals: { booking_id: randomUUID(), outside_facility: 'Elsewhere' },
      clinic_blood_requests: { units: 1 },
      bookings: { duration: 20, queue_no: 1 },
    };
    await sql(true, async (c) => {
      await c.query(`SET session_replication_role = replica`);
      for (const table of MERGE_TABLES) {
        const { rows } = await c.query<{ name: string; type: string; udt: string }>(
          `SELECT column_name AS name, data_type AS type, udt_name AS udt
             FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = $1
              AND is_nullable = 'NO' AND column_default IS NULL`,
          [table],
        );
        const row: Record<string, unknown> = {};
        for (const col of rows) {
          if (col.type === 'USER-DEFINED') {
            const e = await c.query<{ v: string }>(
              `SELECT enumlabel AS v FROM pg_enum WHERE enumtypid = $1::regtype
                ORDER BY enumsortorder LIMIT 1`,
              [`"${col.udt}"`],
            );
            row[col.name] = e.rows[0]!.v;
          } else if (col.type === 'uuid') row[col.name] = randomUUID();
          else if (col.type === 'date' || col.type.startsWith('timestamp'))
            row[col.name] = new Date();
          else if (col.type === 'jsonb' || col.type === 'json') row[col.name] = '{}';
          else if (col.type === 'boolean') row[col.name] = false;
          else if (col.type === 'text') row[col.name] = 'x';
          else row[col.name] = 1;
        }
        Object.assign(
          row,
          { id: randomUUID(), tenant_id: tenant, patient_id: from },
          special[table],
        );
        const names = Object.keys(row);
        await c.query(
          `INSERT INTO ${table} (${names.join(', ')})
           VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`,
          Object.values(row),
        );
      }
    });
    const seen = await w.preview(kept, from);
    expect(seen.merged.counts).toEqual(Object.fromEntries(MERGE_TABLES.map((t) => [t, 1])));
    const done = await w.merge(kept, from);
    expect(done.moved).toEqual({
      ...Object.fromEntries(MERGE_TABLES.map((t) => [t, 1])),
      earlier_files: 0,
    });
    await sql(true, async (c) => {
      for (const table of MERGE_TABLES) {
        const { rows } = await c.query(`SELECT patient_id FROM ${table} WHERE tenant_id = $1`, [
          tenant,
        ]);
        expect([table, rows]).toEqual([table, [{ patient_id: kept }]]);
      }
      const money = await c.query(
        `SELECT patient_share::float AS s FROM clinic_claims WHERE tenant_id = $1`,
        [tenant],
      );
      expect(money.rows).toEqual([{ s: 13 }]);
    });
  });
});

describe('patient merge', () => {
  it('moves the history, leaves the money alone and freezes the old file', async () => {
    const w = await ward();
    const { h, c } = { h: w.h, c: w.h.c };
    const tax = await h.made('/v1/sales/tax-codes', {
      code: 'S15',
      nameAr: 'أساسية',
      nameEn: 'Standard',
      rate: '15',
      category: 'S',
    });
    const item = await h.made('/v1/inventory/items', {
      sku: 'VISIT',
      nameAr: 'كشف',
      nameEn: 'Visit',
      baseUnit: 'pcs',
      isStocked: false,
    });
    await send(c.s, 'put', '/v1/sales/settings', {
      revenueAccountId: c.pick('revenue'),
      returnsAccountId: c.pick('revenue'),
      cogsAccountId: c.pick('expense'),
    }).expect(200);
    await send(c.s, 'put', '/v1/clinic/billing-settings', {
      serviceItemId: item,
      taxCodeId: tax,
    }).expect(200);
    const insurer = await h.made('/v1/clinic/insurers', { name: 'Care Co', copayPercent: 20 });
    await send(c.s, 'patch', `/v1/clinic/doctors/${w.doctor.id}`, { fee: '200' }).expect(200);
    const kept = await h.patient({ birthDate: born(30), phone: '0501111111', allergies: 'Egg' });
    const from = await h.patient({
      birthDate: born(30),
      phone: '0502222222',
      allergies: 'بنسلين',
      chronic: 'Asthma',
      insurerId: insurer,
      memberNo: 'M-9',
    });
    const appointment = (await w.book(from).expect(201)).body.id as string;
    await h
      .post(`/v1/clinic/appointments/${appointment}/fee`, {
        amount: '200',
        insured: true,
        accountId: c.acc['1101'],
      })
      .expect(201);
    const books = () =>
      sql(true, async (db) => {
        const tables = ['sales_invoices', 'sales_receipts', 'journal_entries', 'journal_lines'];
        const out: unknown[] = [];
        for (const t of tables) {
          out.push((await db.query(`SELECT * FROM ${t} ORDER BY id`)).rows);
        }
        return out;
      });
    const before = await books();
    const claimsUrl = `/v1/clinic/claims?from=${now().date}&to=${now().date}`;
    const [claim] = await h.read<any[]>(claimsUrl);
    const old = await w.file(from);

    const done = await w.merge(kept, from, { choices: { name: 'kept', phone: 'kept' } });
    expect(done.moved).toMatchObject({ bookings: 1, clinic_claims: 1 });
    expect(await books()).toEqual(before);
    const [after] = await h.read<any[]>(claimsUrl);
    expect(after).toMatchObject({ amount: claim.amount, owed: claim.owed, memberNo: 'M-9' });

    const file = await w.file(kept);
    expect(file.appointments).toHaveLength(1);
    expect(file.mergedFiles).toEqual([old.fileNo]);
    expect(file.medical).toMatchObject({ allergies: 'Egg\nبنسلين', chronic: 'Asthma' });
    expect(file.insurance).toMatchObject({ insurerId: insurer, memberNo: 'M-9' });
    expect(await w.file(from)).toMatchObject({
      mergedInto: { id: kept, fileNo: file.fileNo },
      medical: null,
      appointments: [],
    });
    // Its number and its phone find the kept file; it is in no list.
    for (const q of [old.fileNo, '0502222222']) {
      const found = await h.read(`/v1/clinic/patients?q=${encodeURIComponent(q)}`);
      expect(found.rows.map((r: any) => r.id)).toEqual([kept]);
    }
    // Nothing new, by any route, and nothing read as if it were empty.
    expect(await h.code(w.patch(from, { name: 'Back' }))).toBe('PATIENT_MERGED');
    expect(await h.code(w.patch(from, { isActive: true }))).toBe('PATIENT_MERGED');
    await w.book(from).expect(400);
    await h
      .post('/v1/clinic/admissions', {
        patientId: from,
        doctorId: w.doctor.id,
        bedId: await h.bed(),
      })
      .expect(400);
    for (const path of ['immunizations', 'blood']) {
      const res = await get(c.s, `/v1/clinic/patients/${from}/${path}`);
      expect([path, res.status, res.body.code]).toEqual([path, 409, 'PATIENT_MERGED']);
    }
    expect(
      await h.code(
        h.post(`/v1/clinic/patients/${from}/blood-group`, { abo: 'A', rhPositive: true }),
      ),
    ).toBe('PATIENT_MERGED');
    // A route with no check of its own is stopped by the database.
    expect(
      await h.code(
        h.post('/v1/clinic/incidents', {
          branchId: c.branch,
          date: now().date,
          minute: 0,
          place: 'Ward',
          type: 'fall',
          severity: 'no_harm',
          patientId: from,
          description: 'x',
        }),
      ),
    ).toBe('PATIENT_MERGED');
    const history = await h.read(`/v1/clinic/patients/${kept}/merges`);
    expect(history).toEqual([
      expect.objectContaining({ fileNo: old.fileNo, reason: 'Opened twice' }),
    ]);
    expect(history[0].before.merged).toMatchObject({ phone: '0502222222', allergies: 'بنسلين' });
  });

  it('refuses an edit made from the file as it was before the merge', async () => {
    const w = await ward();
    const kept = await w.h.patient({ allergies: 'Egg' });
    const from = await w.h.patient({ allergies: 'Penicillin' });
    const opened = await w.file(kept);
    await w.merge(kept, from);
    const stale = { allergies: 'Egg, milk', expectedUpdatedAt: opened.updatedAt };
    expect(await w.h.code(w.patch(kept, stale))).toBe('PATIENT_CHANGED');
    expect((await w.file(kept)).medical.allergies).toBe('Egg\nPenicillin');
    const current = await w.file(kept);
    await w
      .patch(kept, { allergies: 'Egg\nPenicillin\nMilk', expectedUpdatedAt: current.updatedAt })
      .expect(200);
    // That edit made a new version in turn.
    expect(await w.h.code(w.patch(kept, { name: 'X', expectedUpdatedAt: current.updatedAt }))).toBe(
      'PATIENT_CHANGED',
    );
    // A web app loaded before the version was sent still saves.
    await w.patch(kept, { address: 'Street' }).expect(200);
    await w.patch(kept, { expectedUpdatedAt: current.updatedAt }).expect(400);
  });

  it('warns when what is still to be billed would change insurer', async () => {
    const w = await ward();
    const insurer = await w.h.made('/v1/clinic/insurers', { name: 'Care Co', copayPercent: 20 });
    const kept = await w.h.patient();
    const idle = await w.h.patient({ insurerId: insurer });
    expect((await w.preview(kept, idle)).warnings).toEqual([]);
    const booked = await w.h.patient({ insurerId: insurer });
    await w.book(booked).expect(201);
    expect((await w.preview(kept, booked)).warnings).toEqual(['MERGE_INSURER_UNBILLED']);
    // The same insurer on both: nothing changes for what is billed later.
    expect((await w.preview(idle, booked)).warnings).toEqual([]);
  });

  it('moves nothing when the function is called from another company', async () => {
    const w = await ward();
    const other = await ward();
    const kept = await w.h.patient();
    const from = await w.h.patient();
    await w.book(from).expect(201);
    const tenant = w.h.c.o.companyId;
    await sql(true, async (c) => {
      // Marked as a merge would, so only the company stands in the way.
      await c.query('UPDATE clinic_patients SET merged_into_id = $2 WHERE id = $1', [from, kept]);
      const call = async (company: string) => {
        await c.query('BEGIN');
        try {
          await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [company]);
          await c.query('SELECT clinic_merge_patient_records($1, $2)', [from, kept]);
        } finally {
          await c.query('ROLLBACK');
        }
      };
      // As a superuser, which row level security does not hold: the function's own conditions do.
      await expect(call(other.h.c.o.companyId)).rejects.toThrow('CLINIC_MERGE_NOT_MARKED');
      await expect(call('')).rejects.toThrow('CLINIC_MERGE_NOT_MARKED');
      await expect(call(tenant)).resolves.toBeUndefined();
      const { rows } = await c.query(
        'SELECT count(*)::int AS n FROM bookings WHERE patient_id = $1',
        [from],
      );
      expect(rows[0].n).toBe(1);
    });
  });

  it('asks to try again when the database breaks a deadlock', async () => {
    const w = await ward();
    const a = await w.h.patient();
    const b = await w.h.patient();
    const prisma = app.get(PrismaService);
    const ctx = { tenantId: w.h.c.o.companyId, userId: randomUUID() };
    let held = 0;
    let both!: () => void;
    const ready = new Promise<void>((resolve) => (both = resolve));
    const cross = (first: string, second: string) =>
      prisma.forContext(ctx, async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM clinic_patients WHERE id = ${first}::uuid FOR UPDATE`;
        if (++held === 2) both();
        await ready;
        await tx.$executeRaw`SELECT 1 FROM clinic_patients WHERE id = ${second}::uuid FOR UPDATE`;
      });
    const done = await Promise.allSettled([cross(a, b), cross(b, a)]);
    const failed = done.flatMap((d) => (d.status === 'rejected' ? [d.reason as unknown] : []));
    expect(failed).toHaveLength(1);
    const answer = answeredByDatabase(failed[0], '/v1/clinic/patients') as ConflictException;
    expect([answer.getStatus(), answer.getResponse()]).toEqual([409, { code: 'TRY_AGAIN' }]);
  });

  it('asks which value to keep, and twice where the two may be different people', async () => {
    const w = await ward();
    const kept = await w.h.patient({ name: 'Sara Ali', gender: 'female', birthDate: born(30) });
    const from = await w.h.patient({
      name: 'Sarah Ali',
      gender: 'male',
      birthDate: born(31),
      nationalId: '1234567890',
      address: 'Old street',
      medicalNotes: 'second',
    });
    await w.patch(kept, { nationalId: '1234567899', medicalNotes: 'first' }).expect(200);
    const seen = await w.preview(kept, from);
    expect(seen.choose.sort()).toEqual(['birthDate', 'gender', 'name', 'nationalId']);
    expect(seen.confirm.sort()).toEqual(['birthDate', 'gender', 'nationalId']);
    const ready = await w.body(kept, from);
    const refused = async (b: object, status = 400) => {
      const res = await w.post(kept, b);
      expect(res.status).toBe(status);
      return res.body;
    };
    expect(await refused({ ...ready, choices: {} })).toMatchObject({
      code: 'MERGE_CHOICE_REQUIRED',
    });
    expect(await refused({ ...ready, confirm: [] })).toMatchObject({
      code: 'MERGE_CONFIRM_REQUIRED',
    });
    expect(await refused({ ...ready, fileNo: seen.merged.fileNo })).toMatchObject({
      code: 'MERGE_FILE_NO',
    });
    // A file edited after it was compared is compared again.
    await w.patch(from, { address: 'New street' }).expect(200);
    expect(await refused(ready, 409)).toMatchObject({ code: 'MERGE_PREVIEW_OUTDATED' });
    await w.merge(kept, from, {
      choices: { name: 'merged', nationalId: 'merged', gender: 'kept', birthDate: 'kept' },
    });
    const file = await w.file(kept);
    expect(file).toMatchObject({
      name: 'Sarah Ali',
      nationalId: '1234567890',
      gender: 'female',
      address: 'New street',
    });
    expect(file.medical.medicalNotes).toContain('first');
    expect(file.medical.medicalNotes).toContain('second');
  });

  it('is stopped by two blood groups until the bank confirms one', async () => {
    const w = await ward();
    const kept = await w.h.patient();
    const from = await w.h.patient();
    const group = (id: string, abo: string, note?: string) =>
      w.h
        .post(`/v1/clinic/patients/${id}/blood-group`, {
          abo,
          rhPositive: true,
          ...(note ? { note } : {}),
        })
        .expect(201);
    await group(kept, 'A');
    await group(from, 'B');
    const seen = await w.preview(kept, from);
    expect(seen.blocks).toEqual([{ code: 'MERGE_BLOOD_GROUP', detail: 'A+ / B+' }]);
    expect(await w.h.code(w.post(kept, await w.body(kept, from)))).toBe('MERGE_BLOOD_GROUP');
    await group(from, 'A', 'Sample repeated');
    await w.merge(kept, from);
    const blood = await w.h.read(`/v1/clinic/patients/${kept}/blood`);
    expect(blood.groups.map((g: any) => g.abo).sort()).toEqual(['A', 'A', 'B']);
    expect(blood.groups[0].abo).toBe('A');
  });

  it('is stopped by what cannot be held by one file', async () => {
    const w = await ward();
    const admit = async () => w.h.admit(w.doctor.id);
    const a = await admit();
    const b = await admit();
    expect((await w.preview(a.patientId, b.patientId)).blocks).toEqual([
      { code: 'MERGE_BOTH_ADMITTED' },
    ]);
    const other = await w.h.patient();
    await w.h.post('/v1/clinic/emergencies', { patientId: other }).expect(201);
    expect((await w.preview(a.patientId, other)).blocks).toEqual([
      { code: 'MERGE_ADMITTED_AND_EMERGENCY' },
    ]);
    expect(await w.h.code(w.post(a.patientId, await w.body(a.patientId, other)))).toBe(
      'MERGE_ADMITTED_AND_EMERGENCY',
    );
    const third = await w.h.patient();
    await w.h.post('/v1/clinic/emergencies', { patientId: third }).expect(201);
    expect((await w.preview(third, other)).blocks).toEqual([{ code: 'MERGE_BOTH_EMERGENCY' }]);

    const vaccine = await w.h.made('/v1/clinic/vaccines', {
      name: 'BCG',
      doses: [{ doseNo: 1, dueAge: 0, dueUnit: 'day', minIntervalDays: null }],
    });
    const kept = await w.h.patient({ birthDate: born(2) });
    const from = await w.h.patient({ birthDate: born(2) });
    const dose = async (patientId: string) => {
      const id = randomUUID();
      await w.h
        .post(`/v1/clinic/patients/${patientId}/immunizations`, {
          id,
          vaccineId: vaccine,
          doseNo: 1,
          givenOn: now().date,
          givenBy: 'Nurse',
          here: false,
        })
        .expect(201);
      return id;
    };
    await dose(kept);
    const second = await dose(from);
    expect((await w.preview(kept, from)).blocks).toEqual([
      { code: 'MERGE_DOSE_CONFLICT', detail: 'BCG (1)' },
    ]);
    await w.h.post(`/v1/clinic/immunizations/${second}/void`, { reason: 'Twice' }).expect(200);
    await w.merge(kept, from);
    const record = await w.h.read(`/v1/clinic/patients/${kept}/immunizations`);
    expect(record.records).toHaveLength(2);
  });

  it('follows a file merged twice', async () => {
    const w = await ward();
    const [a, b, c] = [await w.h.patient(), await w.h.patient(), await w.h.patient()];
    await w.merge(b, a);
    await w.merge(c, b);
    const last = await w.file(c);
    expect((await w.file(a)).mergedInto.id).toBe(c);
    expect((await w.file(b)).mergedInto.id).toBe(c);
    expect(last.mergedFiles).toHaveLength(2);
    expect(await w.h.read(`/v1/clinic/patients/${c}/merges`)).toHaveLength(2);
    // A merged file is merged once, and nothing is merged into it.
    const d = await w.h.patient();
    expect((await w.preview(d, a)).blocks).toEqual([{ code: 'PATIENT_MERGED' }]);
    expect((await w.preview(a, d)).blocks).toEqual([{ code: 'PATIENT_MERGED' }]);
    expect((await w.preview(c, c)).blocks).toEqual([{ code: 'MERGE_SAME_FILE' }]);
  });

  it('suggests files that look like this one', async () => {
    const w = await ward();
    const mine = await w.h.patient({ name: 'أحمد علي', birthDate: born(40), phone: '0500000001' });
    const named = await w.h.patient({ name: 'احمد  على', birthDate: born(40) });
    const phoned = await w.h.patient({ name: 'Other', phone: '+966500000001' });
    await w.h.patient({ name: 'أحمد علي', birthDate: born(41) });
    const found = await w.h.read(`/v1/clinic/patients/${mine}/duplicates`);
    expect(found.map((f: any) => [f.id, f.reasons])).toEqual([
      [named, ['nameAndBirth']],
      [phoned, ['phone']],
    ]);
  });

  it('lets one of two merges through', async () => {
    const w = await ward();
    for (let i = 0; i < 4; i += 1) {
      const a = await w.h.patient();
      const b = await w.h.patient();
      await w.book(b).expect(201);
      // The same merge twice, or the two files each into the other.
      const one = await w.body(a, b);
      const two = i % 2 ? await w.body(b, a) : one;
      const done = await Promise.all([w.post(a, one), w.post(i % 2 ? b : a, two)]);
      expect(done.map((r) => r.status).sort()).toEqual([200, 409]);
      const files = [await w.file(a), await w.file(b)];
      expect(files.filter((f) => f.mergedInto === null)).toHaveLength(1);
      expect(files.find((f) => f.mergedInto === null).appointments).toHaveLength(1);
    }
  });

  it('leaves no record behind on the merged file when one is made meanwhile', async () => {
    const w = await ward();
    for (let i = 0; i < 4; i += 1) {
      const kept = await w.h.patient();
      const from = await w.h.patient();
      const ready = await w.body(kept, from);
      const [merged, booked] = await Promise.all([w.post(kept, ready), w.book(from)]);
      // Either the booking came first, and the preview is out of date, or it was refused.
      expect([200, 409]).toContain(merged.status);
      if (merged.status === 409) expect(merged.body.code).toBe('MERGE_PREVIEW_OUTDATED');
      else expect((await w.file(from)).appointments).toEqual([]);
      if (booked.status === 201 && merged.status === 200) {
        expect((await w.file(kept)).appointments).toHaveLength(1);
      }
    }
  });

  it('makes a write wait for a merge that holds the file, then refuses it', async () => {
    const w = await ward();
    const kept = await w.h.patient();
    const from = await w.h.patient();
    const tenant = w.h.c.o.companyId;
    await sql(false, async (merging) => {
      await merging.query('BEGIN');
      await merging.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenant]);
      await merging.query('SELECT 1 FROM clinic_patients WHERE id = $1 FOR UPDATE', [from]);
      await merging.query('UPDATE clinic_patients SET merged_into_id = $2 WHERE id = $1', [
        from,
        kept,
      ]);
      let settled = false;
      const writing = w.h
        .post('/v1/clinic/incidents', {
          branchId: w.h.c.branch,
          date: now().date,
          minute: 0,
          place: 'Ward',
          type: 'fall',
          severity: 'no_harm',
          patientId: from,
          description: 'x',
        })
        .then((res) => {
          settled = true;
          return res;
        });
      await new Promise((r) => setTimeout(r, 700));
      expect(settled).toBe(false);
      await merging.query('COMMIT');
      const res = await writing;
      expect([res.status, res.body.code]).toEqual([409, 'PATIENT_MERGED']);
    });
  });

  it('needs its own permission and the medical file, and stays inside the company', async () => {
    const w = await ward();
    const kept = await w.h.patient();
    const from = await w.h.patient();
    const ready = await w.body(kept, from);
    const reception = await w.h.as('std_clinic_reception');
    const noRecords = await w.h.allow('clerk', ['clinic.patients.view', 'clinic.patients.merge']);
    const merger = await w.h.allow('him', [
      'clinic.patients.view',
      'clinic.records.view',
      'clinic.records.write',
      'clinic.patients.merge',
    ]);
    const url = `/v1/clinic/patients/${kept}`;
    for (const s of [reception, w.doctor.s]) {
      await get(s, `${url}/duplicates`).expect(403);
      await get(s, `${url}/merge-preview?from=${from}`).expect(403);
      await w.post(kept, ready, s).expect(403);
    }
    await get(noRecords, `${url}/duplicates`).expect(200);
    await get(noRecords, `${url}/merge-preview?from=${from}`).expect(403);
    await w.post(kept, ready, noRecords).expect(403);

    const other = await ward();
    const theirs = await other.h.patient();
    await get(other.h.c.s, `${url}/duplicates`).expect(404);
    await get(other.h.c.s, `${url}/merge-preview?from=${from}`).expect(404);
    await other.post(kept, ready).expect(404);
    // Neither side of a merge may be another company's file.
    await w.post(kept, { ...ready, fromId: theirs }).expect(404);
    await other.post(theirs, { ...ready, fromId: from }).expect(404);

    await w.post(kept, ready, merger).expect(200);
    await get(other.h.c.s, `${url}/merges`).expect(200, []);
  });
});
