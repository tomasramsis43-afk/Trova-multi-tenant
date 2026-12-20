import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { loadEnv } from '../src/config/env.js';

const DB_URL =
  process.env.TEST_DATABASE_ADMIN_URL ?? 'postgresql://postgres@localhost:5433/postgres';

describe('health', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createApp(loadEnv({ NODE_ENV: 'test', DATABASE_URL: DB_URL }));
    await app.init();
  });
  afterAll(async () => app?.close());

  it('live answers without touching the database', async () => {
    const res = await request(app.getHttpServer()).get('/health/live');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('ready checks the database', async () => {
    const res = await request(app.getHttpServer()).get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', database: 'ok' });
  });

  it('sends security headers', async () => {
    const res = await request(app.getHttpServer()).get('/health/live');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
});

describe('health when the database is down', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createApp(
      loadEnv({ NODE_ENV: 'test', DATABASE_URL: 'postgresql://nobody:x@127.0.0.1:1/none' }),
    );
    await app.init();
  });
  afterAll(async () => app?.close());

  it('ready reports 503 instead of pretending to be healthy', async () => {
    const res = await request(app.getHttpServer()).get('/health/ready');
    expect(res.status).toBe(503);
  });

  it('live still answers', async () => {
    const res = await request(app.getHttpServer()).get('/health/live');
    expect(res.status).toBe(200);
  });
});

describe('config', () => {
  it('refuses to start without a database URL', () => {
    expect(() => loadEnv({ NODE_ENV: 'test' })).toThrow(/DATABASE_URL/);
  });
});
