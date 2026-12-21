import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { AppModule } from './app.module.js';
import { SentryFilter } from './common/sentry.filter.js';
import type { Env } from './config/env.js';

export async function createApp(env: Env): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule.register(env), {
    logger: env.NODE_ENV === 'test' ? false : ['log', 'warn', 'error'],
  });
  // Render and Cloudflare sit in front of the API: trust one proxy hop for req.ip.
  if (env.NODE_ENV === 'production') app.getHttpAdapter().getInstance().set('trust proxy', 1);
  app.use(helmet());
  app.use(cookieParser());
  app.enableCors({
    origin: [env.WEB_ORIGIN],
    credentials: true,
    allowedHeaders: ['content-type', 'x-csrf-token'],
  });
  app.setGlobalPrefix('v1', { exclude: ['health/live', 'health/ready'] });
  app.useGlobalFilters(new SentryFilter(app.get(HttpAdapterHost).httpAdapter));
  app.enableShutdownHooks();
  return app;
}
