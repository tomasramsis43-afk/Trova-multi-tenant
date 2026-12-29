import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import { json, type NextFunction, type Request, type Response } from 'express';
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
  // A spreadsheet's rows need more than the default 100 KB. Only these routes accept it.
  // Wrapped: Nest skips its own body parser when it finds a middleware named jsonParser.
  const importJson = json({ limit: '4mb' });
  app.use('/v1/imports', (req: Request, res: Response, next: NextFunction) =>
    importJson(req, res, next),
  );
  // A thousand diagnosis codes at a time.
  app.use('/v1/clinic/diagnosis-codes/import', (req: Request, res: Response, next: NextFunction) =>
    importJson(req, res, next),
  );
  // A bank statement's lines.
  app.use(
    '/v1/accounting/bank-reconciliation',
    (req: Request, res: Response, next: NextFunction) =>
      req.path === '/statements' ? importJson(req, res, next) : next(),
  );
  // A file of up to 2 MB, base64 encoded.
  const fileJson = json({ limit: '3mb' });
  app.use('/v1/attachments', (req: Request, res: Response, next: NextFunction) =>
    fileJson(req, res, next),
  );
  // One picture, base64 encoded.
  // A sheet of up to 2000 prices.
  const priceJson = json({ limit: '500kb' });
  app.use('/v1/sales/price-lists', (req: Request, res: Response, next: NextFunction) =>
    req.path.endsWith('/import') ? priceJson(req, res, next) : next(),
  );
  const imageJson = json({ limit: '450kb' });
  app.use(
    ['/v1/site/images', '/v1/shop/images'],
    (req: Request, res: Response, next: NextFunction) => imageJson(req, res, next),
  );
  // A rep's day of offline sales, sent together.
  const phoneJson = json({ limit: '500kb' });
  app.use('/v1/distribution/phone', (req: Request, res: Response, next: NextFunction) =>
    phoneJson(req, res, next),
  );
  app.setGlobalPrefix('v1', { exclude: ['health/live', 'health/ready'] });
  app.useGlobalFilters(new SentryFilter(app.get(HttpAdapterHost).httpAdapter));
  app.enableShutdownHooks();
  return app;
}
