import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { RowChangeListener } from './row-change-listener';
import { WmsWebSocketGateway } from './websocket.gateway';
import { AuthModule } from '../../modules/auth/auth.module';
import { EventBusModule } from '../event-bus/event-bus.module';

@Module({
  imports: [
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.get<string>('jwt.secret'),
        signOptions: {
          expiresIn: config.get<string>('jwt.expiresIn', '1h'),
        },
      }),
    }),
    AuthModule,
    EventBusModule,
  ],
  providers: [WmsWebSocketGateway, RowChangeListener],
  exports: [WmsWebSocketGateway],
})
export class WebSocketModule {}
