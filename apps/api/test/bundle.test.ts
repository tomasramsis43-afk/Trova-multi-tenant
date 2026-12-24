import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../../packages/db/test/setup-db.js';

const FILE = fileURLToPath(new URL('../dist/server.mjs', import.meta.url));

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => resolve(port));
    });
  });

// The single file is what runs in production, while the other tests run the sources.
// CI builds before it tests.
describe.skipIf(!existsSync(FILE) && !process.env.CI)('the bundled server', () => {
  let db: TestDb;
  let child: ChildProcess;
  let base = '';
  let log = '';

  beforeAll(async () => {
    db = await createTestDb();
    const port = await freePort();
    base = `http://localhost:${port}`;
    child = spawn(process.execPath, [FILE], {
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'development',
        API_PORT: String(port),
        DATABASE_URL: db.appUrl,
        JOBS_WORKER: 'off',
      },
    });
    child.stdout?.on('data', (d) => (log += d));
    child.stderr?.on('data', (d) => (log += d));
    for (let i = 0; i < 150 && child.exitCode === null; i++) {
      if (
        await fetch(`${base}/health/ready`).then(
          (r) => r.ok,
          () => false,
        )
      )
        return;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`the bundled server did not start:\n${log}`);
  }, 90_000);

  afterAll(async () => {
    child?.kill('SIGKILL');
    await db?.drop();
  });

  const post = (path: string, body: object) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  it('hashes a password, writes it and checks it again', async () => {
    const who = { email: 'bundle@example.com', password: 'correct horse battery' };
    expect((await post('/v1/auth/register', who)).status, log).toBe(202);
    const wrong = await post('/v1/auth/login', { ...who, password: 'wrong horse battery' });
    expect(wrong.status, log).toBe(401);
    expect((await fetch(`${base}/v1/me`)).status).toBe(401);
  });
});
