import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { Logger, Optional, Inject, OnModuleDestroy } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { OnEvent } from '@nestjs/event-emitter';
import { DataSource } from 'typeorm';
import { DomainEvent } from '../../shared/domain/domain-event.base';
import { parseCorsOrigins } from '../../bootstrap';
import { pinRoleRaised } from '../../shared/decorators/current-user.decorator';
import { SessionRepository } from '../../modules/auth/infrastructure/repositories/session.repository';
import { eventsForTenant, mayReceive } from '../event-bus/event-outbox';
import { runAsTenant } from '../../shared/database/tenant-context';
import { OutboxWorker } from '../event-bus/outbox-worker.service';
import { RowChange, RowChangeListener } from './row-change-listener';
import {
  clientAccess,
  effectiveSubscriptionStatus,
} from '../../modules/organization/domain/subscription-state';

/**
 * Dismissal, sign-out and a changed warehouse list reach open sockets at once (see AccessChangeNotify).
 * A blocked organisation, and anything missed while the listener was down, reaches them in this time.
 */
const RECHECK_MS = 60_000;

interface AuthenticatedSocket extends Socket {
  sessionId?: string;
  userId?: string;
  tenantId?: string;
  warehouseId?: string;
  pin?: boolean;
  readWarehouses?: string[] | null;
  /** Number of the last access check: answers may come back in another order. */
  check?: number;
}

/**
 * WebSocket Gateway for real-time WMS events.
 *
 * Socket.IO clients send the access token in the handshake: io(url, { auth: { token } }). A token in the address
 * is refused: addresses end up in proxy logs.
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
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy
{
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(WmsWebSocketGateway.name);
  private readonly connectedClients = new Map<string, AuthenticatedSocket>();
  private recheck?: NodeJS.Timeout;

  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly sessions: SessionRepository,
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource,
    @Optional() private readonly outbox?: OutboxWorker,
    @Optional() private readonly rows?: RowChangeListener,
  ) {}

  afterInit() {
    this.logger.log('WebSocket Gateway initialized');
    this.outbox?.attachClients(() => this.connectedClients.values());
    this.rows?.onChange((change) => this.sendRowChange(change));
    this.rows?.onAccessChange((userId) => void this.recheckAccess(userId));
    this.recheck = setInterval(() => void this.recheckAccess(), RECHECK_MS);
    this.recheck.unref();
  }

  onModuleDestroy() {
    clearInterval(this.recheck);
  }

  /** Access of a session now; null when it is closed, the user is blocked or the organisation has no access. */
  private async openAccess(sessionId: string, userId: string, tenantId: string, pin?: boolean) {
    const access = await runAsTenant(tenantId, () =>
      this.sessions.findOpenAccess(sessionId, userId, tenantId),
    );
    if (!access || access.two_factor_missing || pinRoleRaised(pin, access.role)) return null;
    // SUSPENDED, PENDING and archived organisations get no realtime events; read-only ones keep them.
    const status = effectiveSubscriptionStatus({
      subscriptionStatus: access.subscription_status,
      trialEndsAt: access.trial_ends_at,
      licenseEndsAt: access.license_ends_at,
      isActive: access.is_active,
      activatedAt: access.activated_at,
    });
    return clientAccess(status) === 'NONE' ? null : access;
  }

  /** Everybody, or the sockets of one user. Public for tests. */
  async recheckAccess(userId?: string): Promise<void> {
    for (const client of [...this.connectedClients.values()]) {
      if (userId && client.userId !== userId) continue;
      const check = (client.check = (client.check ?? 0) + 1);
      try {
        const access = await this.openAccess(
          client.sessionId!,
          client.userId!,
          client.tenantId!,
          client.pin,
        );
        if (client.check !== check) continue; // a later check has read newer rights
        if (access) client.readWarehouses = access.read_warehouse_ids ?? null;
        else client.disconnect();
      } catch (error) {
        this.logger.warn(`Access recheck failed: ${(error as Error).message}`);
        return; // the database is down: try again next time
      }
    }
  }

  private sendRowChange({ table, tenantId, warehouseId }: RowChange) {
    const type = `${table === 'inventory_items' ? 'inventory' : table}.changed`;
    const timestamp = new Date().toISOString();
    const event = {
      id: `${type}|${warehouseId}|${timestamp}`,
      type,
      payload: { warehouseId },
      tenantId,
      warehouseId,
      timestamp,
    };
    for (const client of this.connectedClients.values()) {
      if (mayReceive(client, event)) client.emit('event', event);
    }
  }

  async handleConnection(client: AuthenticatedSocket) {
    try {
      const token: unknown = client.handshake.auth?.token;
      if (typeof token !== 'string' || !token) {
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
        pin?: boolean;
      }>(token, { secret });
      const { sid, sub, tenantId } = payload;
      const access =
        sid && sub && tenantId ? await this.openAccess(sid, sub, tenantId, payload.pin) : null;
      if (!access) {
        client.disconnect();
        return;
      }

      // Gone while the database answered: its disconnect event has passed, so nobody would remove it from the list.
      if (client.connected === false) return;

      // Attach user info to socket
      client.sessionId = sid;
      client.userId = payload.sub;
      client.tenantId = payload.tenantId;
      client.warehouseId = payload.warehouseId;
      client.pin = payload.pin;
      client.readWarehouses = access.read_warehouse_ids ?? null;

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
    const { tenantId } = client;
    // Without a last event there is nothing to catch up on: the page has just loaded its data.
    if (!tenantId || !body?.at || !this.dataSource) return [];
    try {
      const events = await runAsTenant(tenantId, () =>
        eventsForTenant(
          {
            query: async (text, params) => {
              const result = await this.dataSource!.query(text, params);
              return Array.isArray(result) ? (result as unknown[]) : [];
            },
          },
          tenantId,
          { at: body?.at ?? null, id: body?.id ?? null },
        ),
      );
      return events.filter((event) => mayReceive(client, event));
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
    const recipients = Array.from(this.connectedClients.values()).filter((client) =>
      mayReceive(client, event),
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
}
