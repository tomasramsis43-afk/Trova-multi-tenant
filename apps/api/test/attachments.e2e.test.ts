import { describe, expect, it } from 'vitest';
import { company, get, member, send, useApp } from './harness.js';

// Room for exactly two of the small files below.
useApp({ ATTACHMENTS_COMPANY_MAX_BYTES: '30' });

const PDF = Buffer.from('%PDF-1.4 hello');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const file = (fileName: string, bytes: Buffer) => ({ fileName, data: bytes.toString('base64') });

describe('attachments', () => {
  it('keeps images and PDF within the limits, behind the document permissions', async () => {
    const c = await company();
    const employee = (
      await send(c.s, 'post', '/v1/hr/employees', {
        branchId: c.branch,
        code: 'E1',
        nameAr: 'موظف',
        hireDate: '2020-01-01',
      }).expect(201)
    ).body.id;
    const path = `/v1/attachments/employees/${employee}`;

    const bad = await send(c.s, 'post', path, file('a.pdf', Buffer.from('<html>'))).expect(400);
    expect(bad.body.code).toBe('ATTACHMENT_TYPE');
    const big = Buffer.concat([PDF, Buffer.alloc(2 * 1024 * 1024)]);
    const large = await send(c.s, 'post', path, file('a.pdf', big)).expect(400);
    expect(large.body.code).toBe('ATTACHMENT_TOO_LARGE');

    const id = (await send(c.s, 'post', path, file('../عقد.exe', PDF)).expect(201)).body.id;
    expect((await get(c.s, path).expect(200)).body).toMatchObject([
      { id, fileName: 'عقد.exe.pdf', contentType: 'application/pdf', size: PDF.length },
    ]);
    const down = await get(c.s, `${path}/${id}`).expect(200);
    expect(down.headers['content-disposition']).toMatch(/^attachment; .*filename\*=UTF-8''/);
    expect(down.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.from(down.body)).toEqual(PDF);

    await send(c.s, 'post', path, file('p.png', PNG)).expect(201);
    const full = await send(c.s, 'post', path, file('q.png', PNG)).expect(409);
    expect(full.body.code).toBe('ATTACHMENTS_FULL');

    const reader = await member(c, 'reader@att.example.com', ['hr.employees.view']);
    await get(reader, `${path}/${id}`).expect(200);
    await send(reader, 'post', path, file('p.png', PNG)).expect(403);
    await send(reader, 'delete', `${path}/${id}`).expect(403);
    const none = await member(c, 'none@att.example.com', ['accounting.journal.view']);
    await get(none, path).expect(403);

    // Another company sees neither the document nor the file.
    const other = await company();
    await get(other.s, path).expect(404);
    await get(other.s, `${path}/${id}`).expect(404);

    await send(c.s, 'delete', `${path}/${id}`).expect(204);
    await get(c.s, `${path}/${id}`).expect(404);
  });

  it('belongs to each kind of document and leaves with a deleted draft', async () => {
    const c = await company();
    const journal = (
      await send(c.s, 'post', '/v1/accounting/journal', {
        date: '2027-01-05',
        branchId: c.branch,
        memo: 'x',
        lines: [
          { accountId: c.pick('expense'), debit: '10' },
          { accountId: c.acc['1101'], credit: '10' },
        ],
      }).expect(201)
    ).body.id;
    const path = `/v1/attachments/journal/${journal}`;
    await send(c.s, 'post', path, file('a.pdf', PDF)).expect(201);
    await send(c.s, 'delete', `/v1/accounting/journal/${journal}`).expect(204);
    await get(c.s, path).expect(404);
    // The room it took is free again.
    for (const kind of ['purchase-invoices', 'expenses', 'maintenance-orders']) {
      await get(c.s, `/v1/attachments/${kind}/${journal}`).expect(404);
    }
    const equipment = (
      await send(c.s, 'post', '/v1/maintenance/equipment', {
        branchId: c.branch,
        name: 'مكنة',
      }).expect(201)
    ).body.id;
    const worker = await member(c, 'worker@att.example.com', ['maintenance.orders.report']);
    const order = (
      await send(worker, 'post', '/v1/maintenance/orders', {
        equipmentId: equipment,
        title: 'عطل',
      }).expect(201)
    ).body.id;
    const orderPath = `/v1/attachments/maintenance-orders/${order}`;
    await send(worker, 'post', orderPath, file('a.pdf', PDF)).expect(201);
    await send(c.s, 'post', orderPath, file('b.pdf', PDF)).expect(201);
    const stranger = await member(c, 'stranger@att.example.com', ['maintenance.orders.report']);
    await get(stranger, orderPath).expect(404);
  });

  it('changes the files of a maintenance order only while it is being worked on', async () => {
    const c = await company();
    const equipment = (
      await send(c.s, 'post', '/v1/maintenance/equipment', {
        branchId: c.branch,
        name: 'مكنة',
      }).expect(201)
    ).body.id;
    const worker = await member(c, 'hand@att.example.com', ['maintenance.orders.report']);
    const order = (
      await send(worker, 'post', '/v1/maintenance/orders', {
        equipmentId: equipment,
        title: 'عطل',
      }).expect(201)
    ).body.id;
    const path = `/v1/attachments/maintenance-orders/${order}`;
    const add = (s: typeof worker) => send(s, 'post', path, file('a.pdf', PDF));
    const mine = (await add(worker).expect(201)).body.id;
    const theirs = (await add(c.s).expect(201)).body.id;
    await send(worker, 'delete', `${path}/${theirs}`).expect(403);
    await send(c.s, 'post', `/v1/maintenance/orders/${order}/cancel`, {}).expect(200);
    for (const s of [worker, c.s]) {
      expect((await add(s).expect(409)).body.code).toBe('WRONG_STATUS');
    }
    await send(worker, 'delete', `${path}/${mine}`).expect(409);
    await send(c.s, 'delete', `${path}/${mine}`).expect(204);
  });
});
