import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { Logger, Optional, Inject } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { OnEvent } from '@nestjs/event-emitter';
import { DataSource } from 'typeorm';
import { DomainEvent } from '../../shared/domain/domain-event.base';
import { parseCorsOrigins } from '../../bootstrap';
import { SessionRepository } from '../../modules/auth/infrastructure/repositories/session.repository';
import { readSocketToken } from './socket-token';
import { eventsForTenant } from '../event-bus/event-outbox';

interface AuthenticatedSocket extends Socket {
  userId?: string;
  tenantId?: string;
  warehouseId?: string;
}

/**
 * WebSocket Gateway for real-time WMS events.
 *
 * Clients connect via: ws://localhost:3030/ws?token=<JWT>
 * Events are broadcast to all authenticated clients in the same tenant.
 */
@WebSocketGateway({
  namespace: '/ws',
  cors: {
    origin: parseCorsOrigins(process.env.APP_CORS_ORIGIN),
    credentials: true,
  },
  transports: ['websocket', 'polling'],
})
export class WmsWebSocketGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(WmsWebSocketGateway.name);
  private readonly connectedClients = new Map<string, AuthenticatedSocket>();

  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly sessions: SessionRepository,
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource,
  ) {}

  afterInit() {
    this.logger.log('WebSocket Gateway initialized');
  }

  async handleConnection(client: AuthenticatedSocket) {
    try {
      // Extract token from query params: ?token=xxx
      const token = readSocketToken(client.handshake);
      if (!token) {
        this.logger.warn(`Client ${client.id} connected without token`);
        client.disconnect();
        return;
      }

      // Verify JWT
      const secret = this.configService.get<string>('jwt.secret');
      const payload = await this.jwtService.verifyAsync<{
        sub?: string;
        sid?: string;
        tenantId?: string;
        warehouseId?: string;
      }>(token, { secret });
      const session = payload.sid ? await this.sessions.findById(payload.sid) : null;
      const sessionOpen =
        session &&
        !session.revokedAt &&
        session.userId === payload.sub &&
        session.expiresAt.getTime() > Date.now();
      if (!sessionOpen) {
        client.disconnect();
        return;
      }

      // Attach user info to socket
      client.userId = payload.sub;
      client.tenantId = payload.tenantId;
      client.warehouseId = payload.warehouseId;

      this.connectedClients.set(client.id, client);
      this.logger.log(
        `Client connected: ${client.id} (user: ${client.userId}, tenant: ${client.tenantId})`,
      );

      // Send welcome message
      client.emit('connected', {
        message: 'Connected to WMS WebSocket',
        timestamp: new Date().toISOString(),
      });
      const listen = client as unknown as {
        on: (
          event: string,
          cb: (
            body: { at?: string | null; id?: string | null },
            ack?: (rows: unknown[]) => void,
          ) => void,
        ) => void;
      };
      listen.on('replay', (body, ack) => {
        void this.replay(client, body).then((rows) => {
          if (typeof ack === 'function') ack(rows);
        });
      });
    } catch (error) {
      this.logger.warn(`Client ${client.id} failed authentication: ${error.message}`);
      client.disconnect();
    }
  }

  handleDisconnect(client: AuthenticatedSocket) {
    this.connectedClients.delete(client.id);
    this.logger.log(`Client disconnected: ${client.id} (user: ${client.userId})`);
  }

  /** A reconnect asks for events this tenant missed. An unknown table returns nothing. */
  async replay(client: AuthenticatedSocket, body: { at?: string | null; id?: string | null }) {
    if (!client.tenantId || !this.dataSource) return [];
    try {
      return await eventsForTenant(
        {
          query: async (text, params) => {
            const result = await this.dataSource!.query(text, params);
            return Array.isArray(result) ? (result as unknown[]) : [];
          },
        },
        client.tenantId,
        { at: body?.at ?? null, id: body?.id ?? null },
      );
    } catch {
      return [];
    }
  }

  /**
   * Listen to all domain events and broadcast to relevant clients.
   * Events are filtered by tenantId to ensure multi-tenancy isolation.
   */
  @OnEvent('**', { async: true })
  async handleDomainEvent(event: DomainEvent) {
    if (!event || !event.eventName) return;

    // Filter clients by tenant
    const recipients = Array.from(this.connectedClients.values()).filter(
      (client) => client.tenantId === event.tenantId,
    );

    if (recipients.length === 0) return;

    const published = event as DomainEvent & { id?: string };
    const payload = {
      id:
        published.id ?? `${event.eventName}|${event.aggregateId}|${event.occurredAt.toISOString()}`,
      type: event.eventName,
      payload: event.payload || {},
      tenantId: event.tenantId,
      warehouseId: (event.payload as { warehouseId?: string } | undefined)?.warehouseId,
      timestamp: event.occurredAt.toISOString(),
    };

    this.logger.debug(`Broadcasting ${event.eventName} to ${recipients.length} clients`);

    recipients.forEach((client) => {
      client.emit('event', payload);
    });
  }

  /**
   * Broadcast a custom message to all clients in a tenant.
   */
  broadcastToTenant(tenantId: string, eventType: string, data: any) {
    const recipients = Array.from(this.connectedClients.values()).filter(
      (client) => client.tenantId === tenantId,
    );

    const payload = {
      type: eventType,
      payload: data,
      tenantId,
      timestamp: new Date().toISOString(),
    };

    recipients.forEach((client) => {
      client.emit('event', payload);
    });
  }
}
