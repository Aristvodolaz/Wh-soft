import './load-env';
import { INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { HttpExceptionFilter } from './shared/filters/http-exception.filter';
import { LoggingInterceptor } from './shared/interceptors/logging.interceptor';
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
    if (!corsOrigin || origins === true || origins.length === 0 || origins.some((origin) => !origin.startsWith('https://'))) {
      throw new Error('Production APP_CORS_ORIGIN must list explicit HTTPS origins');
    }
  }

  app.use(helmet({
    hsts: env === 'production' ? { maxAge: 31_536_000, includeSubDomains: true } : false,
  }));
  app.enableCors({
    origin: parseCorsOrigins(corsOrigin),
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Tenant-ID'],
    credentials: true,
  });
  app.setGlobalPrefix('api');
  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: '1',
  });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );
  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalInterceptors(new LoggingInterceptor(), new TransformInterceptor());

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
