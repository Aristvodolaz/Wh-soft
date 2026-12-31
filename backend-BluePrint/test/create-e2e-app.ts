import { INestApplication } from '@nestjs/common';
import { Test, TestingModuleBuilder } from '@nestjs/testing';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { assertTestDatabase } from '../src/infrastructure/database/seeds/seed-policy';

export async function createE2eApp(
  prepare: (builder: TestingModuleBuilder) => TestingModuleBuilder = (builder) => builder,
): Promise<INestApplication> {
  assertTestDatabase();
  const moduleFixture = await prepare(Test.createTestingModule({ imports: [AppModule] })).compile();
  const app = moduleFixture.createNestApplication();
  configureApp(app);
  await app.init();
  return app;
}
