import 'reflect-metadata';
import { APP_GUARD } from '@nestjs/core';
import { AppModule } from '../../app.module';
import { JwtAuthGuard } from './jwt-auth.guard';

describe('AppModule global guards', () => {
  it('registers JwtAuthGuard as APP_GUARD (deny by default)', () => {
    const providers = Reflect.getMetadata('providers', AppModule) as Array<{
      provide?: unknown;
      useClass?: unknown;
    }>;
    const globalGuards = providers
      .filter((provider) => provider.provide === APP_GUARD)
      .map((provider) => provider.useClass);
    expect(globalGuards).toContain(JwtAuthGuard);
  });
});
