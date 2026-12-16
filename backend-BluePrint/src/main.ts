import './load-env';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';

import { AppModule } from './app.module';
import { configureApp, resolveAppEnv } from './bootstrap';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    bufferLogs: true,
  });

  const config = app.get(ConfigService);
  const port = config.get<number>('APP_PORT', 3030);
  const env = resolveAppEnv({
    APP_ENV: config.get<string>('APP_ENV'),
    NODE_ENV: process.env.NODE_ENV,
  });
  configureApp(app);

  // ── Graceful shutdown ────────────────────────────────────────────────────────
  app.enableShutdownHooks();

  await app.listen(port, '0.0.0.0');
  console.log(`[WMS] Backend running in ${env} mode on port ${port}`);
}

bootstrap().catch((err) => {
  console.error('Fatal error during bootstrap:', err);
  process.exit(1);
});
