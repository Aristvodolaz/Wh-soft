import './load-env';
import {
  ArgumentMetadata,
  BadRequestException,
  INestApplication,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { json, NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { HttpExceptionFilter } from './shared/filters/http-exception.filter';
import { LoggingInterceptor } from './shared/interceptors/logging.interceptor';
import { SystemContextInterceptor } from './shared/interceptors/system-context.interceptor';
import { TransformInterceptor } from './shared/interceptors/transform.interceptor';

export const DEFAULT_CORS_ORIGINS = 'http://localhost:3040,http://localhost:3000';

export function parseCorsOrigins(raw?: string): true | string[] {
  const value = (raw ?? DEFAULT_CORS_ORIGINS).trim();
  if (value === '*') return true;
  return value
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

export function resolveAppEnv(env: NodeJS.ProcessEnv = process.env): string {
  const appEnv = env.APP_ENV;
  if (appEnv === 'development' || appEnv === 'production' || appEnv === 'test') return appEnv;
  if (env.NODE_ENV === 'production' || env.NODE_ENV === 'test') return env.NODE_ENV;
  return 'development';
}

/**
 * Shared HTTP setup for the API process and e2e tests.
 * Reads process.env: ConfigModule copies validated values there during startup,
 * and app.get() would exit the process when ConfigService is not registered.
 */
export function configureApp(app: INestApplication): void {
  const env = resolveAppEnv();
  const corsOrigin = process.env.APP_CORS_ORIGIN;
  if (env === 'production') {
    const origins = parseCorsOrigins(corsOrigin);
    if (
      !corsOrigin ||
      origins === true ||
      origins.length === 0 ||
      origins.some((origin) => !origin.startsWith('https://'))
    ) {
      throw new Error('Production APP_CORS_ORIGIN must list explicit HTTPS origins');
    }
  }

  // Behind a reverse proxy the client address is in X-Forwarded-For. Only the listed proxies are believed,
  // otherwise a client could choose the address its login attempts are counted under.
  app
    .getHttpAdapter()
    .getInstance()
    .set?.('trust proxy', process.env.APP_TRUST_PROXY ?? 'loopback');
  app.use(
    helmet({
      hsts: env === 'production' ? { maxAge: 31_536_000, includeSubDomains: true } : false,
    }),
  );
  // A regulation may hold 2 MB of text; other routes keep the default limit. The wrapper matters: Nest skips
  // its own parser for ALL routes when it finds a middleware named jsonParser.
  const kbJson = json({ limit: '3mb' });
  app.use('/api/v1/kb', (req: Request & { _body?: boolean }, res: Response, next: NextFunction) =>
    kbJson(req, res, (error?: unknown) => {
      if (req.body !== undefined) req._body = true; // the default parser must not read the stream again
      next(error);
    }),
  );
  app.enableCors({
    origin: parseCorsOrigins(corsOrigin),
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Tenant-ID', 'X-Client'], // X-Client: web selects the cookie session (R-02)
    credentials: true,
  });
  app.setGlobalPrefix('api');
  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: '1',
  });
  app.useGlobalPipes(
    {
      // ValidationPipe lets an empty array through as a checked body. No route takes an array.
      transform(value: unknown, { type }: ArgumentMetadata) {
        if (type === 'body' && Array.isArray(value)) {
          throw new BadRequestException('Тело запроса должно быть объектом');
        }
        return value;
      },
    },
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );
  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalInterceptors(
    new LoggingInterceptor(),
    new TransformInterceptor(),
    new SystemContextInterceptor(),
  );

  if (env !== 'production') {
    const port = process.env.APP_PORT ?? '3030';
    const swaggerConfig = new DocumentBuilder()
      .setTitle('WMS Platform API')
      .setDescription('Warehouse Management System API')
      .setVersion('1.0')
      .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }, 'JWT')
      .addTag('health', 'Проверка состояния — Health & readiness checks')
      .addTag('auth', 'Авторизация — login, refresh, mobile PIN')
      .build();
    SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, swaggerConfig), {
      swaggerOptions: { persistAuthorization: true },
      customSiteTitle: 'WMS Platform — API Docs',
    });
    if (process.env.JEST_WORKER_ID === undefined) {
      console.log(`[Swagger] API documentation: http://localhost:${port}/docs`);
    }
  }
}
