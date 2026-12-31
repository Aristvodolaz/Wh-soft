import { INestApplication, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { SessionRepository } from '../src/modules/auth/infrastructure/repositories/session.repository';
import { WmsWebSocketGateway } from '../src/infrastructure/websocket/websocket.gateway';

/**
 * WebSocket handshake auth, without a database.
 * Uses the Socket.IO polling transport over HTTP (supertest), so no socket client library is needed.
 * A valid-token connection is the control: it proves the harness can see `connected`.
 */
const SECRET = 'ws-test-access-secret-0123456789abcdef';

describe('WebSocket handshake authentication (e2e)', () => {
  let app: INestApplication;
  let jwt: JwtService;
  const sessions = { findOpenAccess: jest.fn() };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [JwtModule.register({ secret: SECRET })],
      providers: [
        WmsWebSocketGateway,
        {
          provide: ConfigService,
          useValue: { get: (key: string) => (key === 'jwt.secret' ? SECRET : undefined) },
        },
        { provide: SessionRepository, useValue: sessions },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    // Listen once: supertest on a non-listening server opens a new engine per request, which drops the sid.
    await app.listen(0);
    jwt = moduleRef.get(JwtService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    sessions.findOpenAccess.mockResolvedValue({
      subscription_status: 'ACTIVE',
      trial_ends_at: null,
      is_active: true,
      activated_at: new Date(),
      read_warehouse_ids: null,
    });
  });

  /** Opens an engine.io session, sends a Socket.IO CONNECT to /ws with the auth payload, and collects packets. */
  async function connectWs(
    auth: Record<string, unknown> | null,
    address: Record<string, string> = {},
  ): Promise<string> {
    const http = () => request(app.getHttpServer());
    const open = await http()
      .get('/socket.io/')
      .query({ EIO: '4', transport: 'polling', ...address })
      .expect(200);
    const sid = /"sid":"([^"]+)"/.exec(open.text)?.[1];
    if (!sid) throw new Error(`no engine.io sid in: ${open.text}`);

    const connect = auth ? `40/ws,${JSON.stringify(auth)}` : '40/ws,';
    await http()
      .post('/socket.io/')
      .query({ EIO: '4', transport: 'polling', sid })
      .set('Content-Type', 'text/plain;charset=UTF-8')
      .send(connect)
      .expect(200);

    let collected = '';
    for (let i = 0; i < 10; i++) {
      const poll = await http().get('/socket.io/').query({ EIO: '4', transport: 'polling', sid });
      collected += poll.text;
      if (collected.includes('41/ws') || collected.includes('42/ws,["connected"')) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return collected;
  }

  it('refuses a connection with no token', async () => {
    const packets = await connectWs(null);
    expect(packets).not.toContain('42/ws,["connected"');
    expect(packets).toContain('41/ws');
  });

  it('refuses a connection with a forged token', async () => {
    const forged = new JwtService({ secret: 'attacker-secret-0123456789abcdef' }).sign({
      sub: 'user-1',
      tenantId: 'tenant-1',
      sid: 'sid-1',
    });
    const packets = await connectWs({ token: forged });
    expect(packets).not.toContain('42/ws,["connected"');
    expect(packets).toContain('41/ws');
  });

  it('refuses a valid token whose session is revoked', async () => {
    sessions.findOpenAccess.mockResolvedValueOnce(null);
    const token = jwt.sign({ sub: 'user-1', tenantId: 'tenant-1', sid: 'sid-1', typ: 'access' });
    const packets = await connectWs({ token });
    expect(packets).not.toContain('42/ws,["connected"');
    expect(packets).toContain('41/ws');
  });

  it('refuses a valid token in the address and does not write it to the log', async () => {
    const written: string[] = [];
    const spies = (['log', 'warn', 'error', 'debug'] as const).map((level) =>
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((...args: unknown[]) => void written.push(args.join(' '))),
    );
    const token = jwt.sign({ sub: 'user-1', tenantId: 'tenant-1', sid: 'sid-1', typ: 'access' });
    const packets = await connectWs(null, { token });
    const accepted = await connectWs({ token });
    spies.forEach((spy) => spy.mockRestore());
    expect(packets).not.toContain('42/ws,["connected"');
    expect(packets).toContain('41/ws');
    expect(accepted).toContain('42/ws,["connected"');
    expect(written.join()).toContain('Client connected');
    expect(written.join()).not.toContain(token);
  });

  it('refuses an expired token, a renewed one of the same session connects', async () => {
    const claims = { sub: 'user-1', tenantId: 'tenant-1', sid: 'sid-1', typ: 'access' };
    const expired = await connectWs({ token: jwt.sign(claims, { expiresIn: -1 }) });
    expect(expired).not.toContain('42/ws,["connected"');
    expect(expired).toContain('41/ws');
    expect(await connectWs({ token: jwt.sign(claims) })).toContain('42/ws,["connected"');
  });

  it('accepts a valid token with an open session (control)', async () => {
    const token = jwt.sign({ sub: 'user-1', tenantId: 'tenant-1', sid: 'sid-1', typ: 'access' });
    const packets = await connectWs({ token });
    expect(packets).toContain('42/ws,["connected"');
  });

  it('closes an open socket once the access behind it is gone, and refreshes the warehouses of the others', async () => {
    const gateway = app.get(WmsWebSocketGateway);
    const clients = (gateway as unknown as { connectedClients: Map<string, unknown> })
      .connectedClients;
    clients.clear();
    const socket = (id: string) => ({
      id,
      sessionId: id,
      userId: 'user-1',
      tenantId: 'tenant-1',
      disconnect: jest.fn(),
      readWarehouses: undefined,
    });
    const [kept, dismissed] = [socket('kept'), socket('dismissed')];
    clients.set('kept', kept);
    clients.set('dismissed', dismissed);
    const open = await sessions.findOpenAccess();
    sessions.findOpenAccess
      .mockResolvedValueOnce({ ...open, read_warehouse_ids: ['wh-1'] })
      .mockResolvedValueOnce(null);
    await gateway.recheckAccess();
    expect(kept.disconnect).not.toHaveBeenCalled();
    expect(kept.readWarehouses).toEqual(['wh-1']);
    expect(dismissed.disconnect).toHaveBeenCalled();
    clients.clear();
  });
});
