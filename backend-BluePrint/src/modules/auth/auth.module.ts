import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { TypeOrmModule } from '@nestjs/typeorm';

import { Tenant } from './domain/entities/tenant.entity';
import { User } from './domain/entities/user.entity';
import { UserSession } from './domain/entities/user-session.entity';

import { SessionRepository } from './infrastructure/repositories/session.repository';
import { TenantRepository } from './infrastructure/repositories/tenant.repository';
import { UserRepository } from './infrastructure/repositories/user.repository';

import { AuthService } from './application/services/auth.service';
import { TwoFactorService } from './application/services/two-factor.service';
import { JwtRefreshStrategy } from './application/strategies/jwt-refresh.strategy';
import { JwtStrategy } from './application/strategies/jwt.strategy';
import { LocalStrategy } from './application/strategies/local.strategy';
import { MobilePinStrategy } from './application/strategies/mobile-pin.strategy';

import { AuthController } from './interface/controllers/auth.controller';
import { TwoFactorController } from './interface/controllers/two-factor.controller';
import { UsersController } from './interface/controllers/users.controller';

@Module({
  imports: [
    // Register TypeORM repositories for this module
    TypeOrmModule.forFeature([User, Tenant, UserSession]),

    // Default strategy used by the global JwtAuthGuard
    PassportModule.register({ defaultStrategy: 'jwt' }),

    // JwtModule configured from environment — secret validated by Joi at startup
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.get<string>('jwt.secret'),
        signOptions: {
          expiresIn: config.get<string>('jwt.expiresIn', '1h'),
        },
      }),
    }),
  ],
  controllers: [AuthController, TwoFactorController, UsersController],
  providers: [
    // Application layer
    AuthService,
    TwoFactorService,

    // Infrastructure layer
    UserRepository,
    TenantRepository,
    SessionRepository,

    // Passport strategies
    LocalStrategy,
    JwtStrategy,
    JwtRefreshStrategy,
    MobilePinStrategy,
  ],
  exports: [
    // Expose for other modules that need JWT verification or user lookups
    AuthService,
    UserRepository,
    TenantRepository,
    SessionRepository,
    JwtModule,
  ],
})
export class AuthModule {}
