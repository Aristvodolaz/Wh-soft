import { Module, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { resolveAppEnv } from '../../bootstrap';
import { checkDatabaseRole } from './database-role';
import { databaseSsl } from './release-policy';
import { TenantClient } from './tenant-client';

@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'postgres',
        host: config.get<string>('DB_HOST'),
        port: config.get<number>('DB_PORT'),
        username: config.get<string>('DB_USER'),
        password: config.get<string>('DB_PASSWORD'),
        database: config.get<string>('DB_NAME'),
        ssl: databaseSsl(process.env),
        entities: [__dirname + '/../../**/*.entity{.ts,.js}'],
        migrations: [__dirname + '/migrations/*{.ts,.js}'],
        migrationsRun: false,
        synchronize: false,
        logging: config.get<string>('APP_ENV') === 'development',
        extra: {
          Client: TenantClient, // carries the caller's organisation into row-level security
          max: config.get<number>('DB_POOL_MAX', 20),
          min: 2,
          idleTimeoutMillis: 30000,
          connectionTimeoutMillis: 10000,
          // Starting parallel processes took longer than the live panels themselves; long reports still get them.
          options: '-c parallel_setup_cost=5000',
        },
      }),
    }),
  ],
  exports: [TypeOrmModule],
})
export class DatabaseModule implements OnModuleInit {
  constructor(private readonly dataSource: DataSource) {}

  onModuleInit(): Promise<void> {
    return checkDatabaseRole((sql) => this.dataSource.query(sql), resolveAppEnv() === 'production');
  }
}
