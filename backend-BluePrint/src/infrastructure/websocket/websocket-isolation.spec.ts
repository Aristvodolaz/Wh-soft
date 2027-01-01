import { DomainEvent } from '../../shared/domain/domain-event.base';
import { databaseSettings } from '../../shared/database/tenant-context';
import { RowChange } from './row-change-listener';
import { WmsWebSocketGateway } from './websocket.gateway';

const [A, B] = ['tenant-a', 'tenant-b'];
const ACCESS = {
  subscription_status: 'ACTIVE',
  trial_ends_at: null,
  is_active: true,
  activated_at: new Date(),
  read_warehouse_ids: null as string[] | null,
};

/** Who receives what: organisations and warehouse lists on every path an event can take to a socket. */
describe('WebSocket isolation', () => {
  const access: Record<string, object | null> = {};
  let rowChange: (change: RowChange) => void;
  let accessChange: (userId: string) => void;
  const dataSource = { query: jest.fn() };
  const readAccess = async (sid: string): Promise<unknown> => access[sid] ?? null;
  const findOpenAccess = jest.fn(readAccess);
  const gateway = new WmsWebSocketGateway(
    { verifyAsync: async (token: string) => JSON.parse(token) } as never,
    { get: () => 'secret' } as never,
    { findOpenAccess } as never,
    dataSource as never,
    undefined,
    {
      onChange: (deliver: typeof rowChange) => (rowChange = deliver),
      onAccessChange: (changed: typeof accessChange) => (accessChange = changed),
    } as never,
  );

  type Client = Parameters<WmsWebSocketGateway['handleConnection']>[0] & { got: string[] };
  async function connect(
    sid: string,
    tenantId: string,
    row: object,
    extra: { pin?: boolean; connected?: boolean } = {},
  ): Promise<Client> {
    access[sid] = { ...ACCESS, ...row };
    const got: string[] = [];
    const client = {
      id: sid,
      got,
      connected: extra.connected ?? true,
      handshake: { auth: { token: JSON.stringify({ sid, sub: sid, tenantId, pin: extra.pin }) } },
      emit: (name: string, event: { id: string }) => name === 'event' && got.push(event.id),
      on: jest.fn(),
      disconnect: jest.fn(),
    } as unknown as Client;
    await gateway.handleConnection(client);
    return client;
  }

  let clients: Record<'allA' | 'wh1A' | 'noneA' | 'allB', Client>;
  beforeEach(async () => {
    findOpenAccess.mockImplementation(readAccess);
    gateway.afterInit();
    clients = {
      allA: await connect('all-a', A, {}),
      wh1A: await connect('wh1-a', A, { read_warehouse_ids: ['wh-1'] }),
      noneA: await connect('none-a', A, { read_warehouse_ids: [] }),
      allB: await connect('all-b', B, {}),
    };
  });
  afterEach(() => {
    Object.values(clients).forEach((c) => gateway.handleDisconnect(c));
    gateway.onModuleDestroy();
  });
  const received = () =>
    Object.fromEntries(Object.entries(clients).map(([name, c]) => [name, c.got.length]));

  it.each([
    ['wh-1', { allA: 1, wh1A: 1, noneA: 0, allB: 0 }],
    ['wh-2', { allA: 1, wh1A: 0, noneA: 0, allB: 0 }],
  ])('a changed row and a domain event of %s stay in place', async (warehouseId, expected) => {
    rowChange({ table: 'orders', tenantId: A, warehouseId });
    expect(received()).toEqual(expected);
    Object.values(clients).forEach((c) => c.got.splice(0));

    const event = {
      eventName: 'order.shipped',
      aggregateId: 'o-1',
      tenantId: A,
      occurredAt: new Date(),
      payload: { warehouseId },
    } as unknown as DomainEvent;
    await gateway.handleDomainEvent(event);
    expect(received()).toEqual(expected);
  });

  it('an event that names no warehouse is not shown to a user limited to some', async () => {
    await gateway.handleDomainEvent({
      eventName: 'tenant.changed',
      aggregateId: A,
      tenantId: A,
      occurredAt: new Date(),
      payload: {},
    } as unknown as DomainEvent);
    expect(received()).toEqual({ allA: 1, wh1A: 0, noneA: 0, allB: 0 });
  });

  it('a replay reads as the organisation of the socket and drops closed warehouses', async () => {
    const contexts: unknown[] = [];
    dataSource.query.mockImplementation(async (_sql: string, params: unknown[]) => {
      contexts.push([databaseSettings(), params[0]]);
      return ['wh-1', 'wh-2'].map((warehouseId) => ({
        id: warehouseId,
        tenantId: params[0],
        type: 'order.shipped',
        aggregateId: 'o',
        payload: { warehouseId },
        occurredAt: new Date(),
      }));
    });
    const since = { at: '2026-01-01T00:00:00Z', tenantId: B }; // an organisation in the message is ignored
    const ids = async (c: Client) => (await gateway.replay(c, since)).map((e) => e.id);
    expect(await ids(clients.wh1A)).toEqual(['wh-1']);
    expect(await ids(clients.noneA)).toEqual([]);
    expect(await ids(clients.allA)).toEqual(['wh-1', 'wh-2']);
    expect(contexts).toEqual(Array(3).fill([[A, ''], A]));
  });

  it.each([
    ['a closed session', null],
    ['a suspended organisation', { ...ACCESS, subscription_status: 'SUSPENDED' }],
    [
      'an administrator who must first turn on the second factor',
      { ...ACCESS, two_factor_missing: true },
    ],
  ])('refuses %s, also on the recheck of an open socket', async (_name, row) => {
    access['all-a'] = row;
    await gateway.recheckAccess();
    expect(clients.allA.disconnect).toHaveBeenCalled();
    expect(clients.wh1A.disconnect).not.toHaveBeenCalled();
  });

  it('a changed access is read again at once, for the sockets of that user only', async () => {
    access['wh1-a'] = { ...ACCESS, read_warehouse_ids: ['wh-2'] };
    access['all-a'] = null;
    accessChange('wh1-a');
    await new Promise((resolve) => setImmediate(resolve));
    rowChange({ table: 'orders', tenantId: A, warehouseId: 'wh-1' });
    expect(clients.wh1A.got).toEqual([]);
    rowChange({ table: 'orders', tenantId: A, warehouseId: 'wh-2' });
    expect(clients.wh1A.got).toHaveLength(1);
    expect(clients.allA.disconnect).not.toHaveBeenCalled();
  });

  it('an older answer that comes last does not bring the old warehouses back', async () => {
    const answers: Array<(row: unknown) => void> = [];
    findOpenAccess.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    const checks = [gateway.recheckAccess('wh1-a'), gateway.recheckAccess('wh1-a')];
    answers[1]({ ...ACCESS, read_warehouse_ids: ['wh-2'] });
    answers[0]({ ...ACCESS, read_warehouse_ids: ['wh-1'] });
    await Promise.all(checks);
    rowChange({ table: 'orders', tenantId: A, warehouseId: 'wh-1' });
    expect(clients.wh1A.got).toEqual([]);
  });

  it('50 users changed at once cost one read per open socket', async () => {
    const ids = Array.from({ length: 50 }, (_, n) => `mass-${n}`);
    const open = await Promise.all(ids.map((id) => connect(id, A, {})));
    findOpenAccess.mockClear();
    ids.forEach(accessChange);
    await new Promise((resolve) => setImmediate(resolve));
    expect(findOpenAccess).toHaveBeenCalledTimes(50);
    open.forEach((client) => gateway.handleDisconnect(client));
  });

  it('a PIN session of an employee who became a manager closes, as it does over HTTP', async () => {
    const worker = await connect('pin-a', A, { role: 'WORKER' }, { pin: true });
    expect(worker.disconnect).not.toHaveBeenCalled();
    access['pin-a'] = { ...ACCESS, role: 'MANAGER' };
    await gateway.recheckAccess();
    expect(worker.disconnect).toHaveBeenCalled();
    gateway.handleDisconnect(worker);
  });

  it('a client that left during the check is not kept in the list', async () => {
    const list = (gateway as unknown as { connectedClients: Map<string, unknown> })
      .connectedClients;
    await connect('gone-a', A, {}, { connected: false });
    expect(list.has('gone-a')).toBe(false);
  });
});
