import 'reflect-metadata';
import { Controller, ExecutionContext, Get, INestApplication, Post } from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import * as request from 'supertest';
import { AppModule } from '../../app.module';
import { Public } from '../decorators/public.decorator';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { JwtStrategy } from '../../modules/auth/application/strategies/jwt.strategy';
import { SessionRepository } from '../../modules/auth/infrastructure/repositories/session.repository';
import { PlanModule } from '../../modules/organization/domain/plan';
import { SubscriptionStatus as S } from '../../modules/organization/domain/subscription-state';
import { AllowWhenReadOnly, RequirePlanModule, SkipSubscription } from './subscription.decorators';
import { isExemptControllerPath, SubscriptionGuard } from './subscription.guard';

type Row = {
  subscription_status: string;
  trial_ends_at: Date | null;
  is_active: boolean;
  activated_at: Date | null;
};
const row = (over: Partial<Row> = {}): Row => ({
  subscription_status: 'ACTIVE',
  trial_ends_at: null,
  is_active: true,
  activated_at: new Date('2026-01-01T00:00:00Z'),
  ...over,
});

@Controller('items')
class ItemsController {
  @Get() list() {
    return { ok: true };
  }
  @Post() create() {
    return { ok: true };
  }
  @Post('export') @AllowWhenReadOnly() exportAll() {
    return { ok: true };
  }
  @Post('skip') @SkipSubscription() skipped() {
    return { ok: true };
  }
}

@Controller('sync')
class SyncProbeController {
  @Post('push') push() {
    return { ok: true };
  }
  @Get('pull') pull() {
    return { ok: true };
  }
}

@Controller('auth')
class AuthProbeController {
  @Post('logout') logout() {
    return { ok: true };
  }
}

@Controller('auth/invitations')
class InvitationProbeController {
  @Public() @Post('accept') accept() {
    return { ok: true };
  }
}

@Controller('platform')
class PlatformProbeController {
  @Post('organizations') create() {
    return { ok: true };
  }
}

@Controller('health')
class HealthProbeController {
  @Public() @Get() health() {
    return { ok: true };
  }
}

// ---------------------------------------------------------------------------------------------
// Unit: status x method matrix, no HTTP stack.
// ---------------------------------------------------------------------------------------------

function ctx(
  method: string,
  handler: (...a: unknown[]) => unknown,
  cls: object,
  tenantId: string | null = 't1',
) {
  return {
    getType: () => 'http',
    getHandler: () => handler,
    getClass: () => cls,
    switchToHttp: () => ({
      getRequest: () => ({ method, user: tenantId ? { tenantId } : undefined }),
    }),
  } as unknown as ExecutionContext;
}

function guardWith(result: Row | null) {
  const query = jest.fn().mockResolvedValue(result ? [result] : []);
  return {
    guard: new SubscriptionGuard(new Reflector(), { query } as unknown as DataSource),
    query,
  };
}

const proto = ItemsController.prototype;
const METHODS = ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE'];
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

describe('SubscriptionGuard (unit)', () => {
  it.each([
    [S.ACTIVE, ['LOADING'], false],
    [S.ACTIVE, ['SLOTTING'], true],
    [S.ACTIVE, null, true],
    [S.EXPIRED, ['LOADING'], false],
    [S.TRIAL, ['LOADING'], true],
  ])('module route, %s with modules %j -> allowed: %s', async (status, modules, allowed) => {
    class Slotting {
      @RequirePlanModule(PlanModule.SLOTTING)
      plan() {}
    }
    const { guard } = guardWith({
      ...row({ subscription_status: status }),
      plan_modules: modules,
    } as never);
    const run = guard.canActivate(ctx('GET', Slotting.prototype.plan, Slotting));
    if (allowed) await expect(run).resolves.toBe(true);
    else
      await expect(run).rejects.toMatchObject({
        status: 403,
        response: { code: 'PLAN_MODULE_REQUIRED' },
      });
  });

  const expectations: Array<[S, 'WRITE' | 'READ' | 'NONE', string | null]> = [
    [S.TRIAL, 'WRITE', null],
    [S.ACTIVE, 'WRITE', null],
    [S.READ_ONLY, 'READ', 'SUBSCRIPTION_READ_ONLY'],
    [S.EXPIRED, 'READ', 'SUBSCRIPTION_READ_ONLY'],
    [S.PENDING, 'NONE', 'SUBSCRIPTION_PENDING'],
    [S.SUSPENDED, 'NONE', 'SUBSCRIPTION_SUSPENDED'],
    [S.CANCELLED, 'NONE', 'SUBSCRIPTION_INACTIVE'],
    [S.ARCHIVED, 'NONE', 'SUBSCRIPTION_INACTIVE'],
  ];

  for (const [status, access, code] of expectations) {
    for (const method of METHODS) {
      const allowed = access === 'WRITE' || (access === 'READ' && SAFE.has(method));
      it(`${status} x ${method} -> ${allowed ? 'allowed' : `403 ${code}`}`, async () => {
        const { guard } = guardWith(row({ subscription_status: status }));
        const run = guard.canActivate(ctx(method, proto.list, ItemsController));
        if (allowed) await expect(run).resolves.toBe(true);
        else
          await expect(run).rejects.toMatchObject({
            status: 403,
            response: { code, details: { subscriptionStatus: status } },
          });
      });
    }
  }

  it('an expired trial (stored TRIAL) is treated as EXPIRED: reads pass, writes 403', async () => {
    const expired = row({ subscription_status: 'TRIAL', trial_ends_at: new Date(Date.now() - 1) });
    await expect(
      guardWith(expired).guard.canActivate(ctx('GET', proto.list, ItemsController)),
    ).resolves.toBe(true);
    await expect(
      guardWith(expired).guard.canActivate(ctx('POST', proto.create, ItemsController)),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: 'SUBSCRIPTION_READ_ONLY', details: { subscriptionStatus: S.EXPIRED } },
    });
  });

  it('a running trial allows writes', async () => {
    const running = row({
      subscription_status: 'TRIAL',
      trial_ends_at: new Date(Date.now() + 86_400_000),
    });
    await expect(
      guardWith(running).guard.canActivate(ctx('POST', proto.create, ItemsController)),
    ).resolves.toBe(true);
  });

  it('is_active=false is SUSPENDED: even GET is refused', async () => {
    const { guard } = guardWith(row({ is_active: false }));
    await expect(guard.canActivate(ctx('GET', proto.list, ItemsController))).rejects.toMatchObject({
      response: { code: 'SUBSCRIPTION_SUSPENDED' },
    });
  });

  it('@AllowWhenReadOnly passes a POST in READ_ONLY/EXPIRED but not in SUSPENDED', async () => {
    for (const s of [S.READ_ONLY, S.EXPIRED]) {
      await expect(
        guardWith(row({ subscription_status: s })).guard.canActivate(
          ctx('POST', proto.exportAll, ItemsController),
        ),
      ).resolves.toBe(true);
    }
    await expect(
      guardWith(row({ subscription_status: S.SUSPENDED })).guard.canActivate(
        ctx('POST', proto.exportAll, ItemsController),
      ),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('sync: push refused and pull allowed in READ_ONLY; both refused in SUSPENDED', async () => {
    const sp = SyncProbeController.prototype;
    const ro = row({ subscription_status: S.READ_ONLY });
    await expect(
      guardWith(ro).guard.canActivate(ctx('POST', sp.push, SyncProbeController)),
    ).rejects.toMatchObject({
      response: { code: 'SUBSCRIPTION_READ_ONLY' },
    });
    await expect(
      guardWith(ro).guard.canActivate(ctx('GET', sp.pull, SyncProbeController)),
    ).resolves.toBe(true);
    const su = row({ subscription_status: S.SUSPENDED });
    await expect(
      guardWith(su).guard.canActivate(ctx('GET', sp.pull, SyncProbeController)),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      guardWith(su).guard.canActivate(ctx('POST', sp.push, SyncProbeController)),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('exempt controllers and @Public/@SkipSubscription do not query the database', async () => {
    const { guard, query } = guardWith(row({ subscription_status: S.SUSPENDED }));
    await expect(
      guard.canActivate(ctx('POST', AuthProbeController.prototype.logout, AuthProbeController)),
    ).resolves.toBe(true);
    await expect(
      guard.canActivate(
        ctx('POST', PlatformProbeController.prototype.create, PlatformProbeController),
      ),
    ).resolves.toBe(true);
    await expect(
      guard.canActivate(
        ctx('POST', InvitationProbeController.prototype.accept, InvitationProbeController, null),
      ),
    ).resolves.toBe(true);
    await expect(
      guard.canActivate(
        ctx('GET', HealthProbeController.prototype.health, HealthProbeController, null),
      ),
    ).resolves.toBe(true);
    await expect(guard.canActivate(ctx('POST', proto.skipped, ItemsController))).resolves.toBe(
      true,
    );
    expect(query).not.toHaveBeenCalled();
  });

  it('fails closed without a tenant on a protected route, or for an unknown tenant', async () => {
    await expect(
      guardWith(row()).guard.canActivate(ctx('GET', proto.list, ItemsController, null)),
    ).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      guardWith(null).guard.canActivate(ctx('GET', proto.list, ItemsController)),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: 'SUBSCRIPTION_INACTIVE' },
    });
  });

  it('reads the tenant from the verified user, by id', async () => {
    const { guard, query } = guardWith(row());
    await guard.canActivate(ctx('GET', proto.list, ItemsController, 'tenant-from-token'));
    expect(query).toHaveBeenCalledWith(expect.stringContaining('FROM tenants WHERE id = $1'), [
      'tenant-from-token',
    ]);
  });

  it('ignores non-HTTP contexts (WebSocket is checked in the gateway)', async () => {
    const { guard, query } = guardWith(null);
    await expect(
      guard.canActivate({ getType: () => 'ws' } as unknown as ExecutionContext),
    ).resolves.toBe(true);
    expect(query).not.toHaveBeenCalled();
  });

  it('isExemptControllerPath matches whole segments only', () => {
    expect(isExemptControllerPath('auth')).toBe(true);
    expect(isExemptControllerPath('auth/invitations')).toBe(true);
    expect(isExemptControllerPath('/platform')).toBe(true);
    expect(isExemptControllerPath(['metrics'])).toBe(true);
    expect(isExemptControllerPath('authors')).toBe(false);
    expect(isExemptControllerPath('platforms')).toBe(false);
    expect(isExemptControllerPath('inventory')).toBe(false);
    expect(isExemptControllerPath(undefined)).toBe(false);
  });
});

describe('AppModule registers SubscriptionGuard after JwtAuthGuard', () => {
  it('global guard order', () => {
    const providers = Reflect.getMetadata('providers', AppModule) as Array<{
      provide?: unknown;
      useClass?: unknown;
    }>;
    const guards = providers.filter((p) => p.provide === APP_GUARD).map((p) => p.useClass);
    expect(guards.indexOf(SubscriptionGuard)).toBeGreaterThan(guards.indexOf(JwtAuthGuard));
    expect(guards.indexOf(JwtAuthGuard)).toBeGreaterThanOrEqual(0);
  });
});

// ---------------------------------------------------------------------------------------------
// HTTP: real JwtAuthGuard + JwtStrategy + SubscriptionGuard, stubbed repositories and DataSource.
// ---------------------------------------------------------------------------------------------

describe('SubscriptionGuard over HTTP (supertest)', () => {
  const SECRET = 'unit-test-access-secret-0123456789abcdef';
  let app: INestApplication;
  const tenantRow = { current: row() };
  const dataSource = { query: jest.fn(async () => [tenantRow.current]) };
  const sessions = {
    findOpenAccess: jest.fn(async () => ({
      role: 'WAREHOUSE_ADMIN',
      email: null,
      ...tenantRow.current,
    })),
  };
  // Issued while the organisation was ACTIVE and never reissued: the guard must judge it by the current status.
  const oldToken = new JwtService({}).sign(
    {
      sub: 'u1',
      tenantId: 't1',
      sid: 's1',
      role: 'WAREHOUSE_ADMIN',
      typ: 'access',
      subscriptionStatus: 'ACTIVE',
    },
    { secret: SECRET },
  );

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [
        ItemsController,
        SyncProbeController,
        AuthProbeController,
        PlatformProbeController,
        HealthProbeController,
      ],
      providers: [
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: APP_GUARD, useClass: SubscriptionGuard },
        { provide: ConfigService, useValue: { getOrThrow: () => SECRET } },
        { provide: DataSource, useValue: dataSource },
        { provide: SessionRepository, useValue: sessions },
        JwtStrategy,
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    tenantRow.current = row();
  });

  const http = () => request(app.getHttpServer());
  const auth = { Authorization: `Bearer ${oldToken}` };

  it('ACTIVE: write allowed, judged by the row the session check has read', async () => {
    dataSource.query.mockClear();
    await http().post('/items').set(auth).expect(201);
    expect(dataSource.query).not.toHaveBeenCalled();
  });

  it('old JWT after the trial expired: GET 200, POST 403 SUBSCRIPTION_READ_ONLY', async () => {
    tenantRow.current = row({
      subscription_status: 'TRIAL',
      trial_ends_at: new Date(Date.now() - 1000),
    });
    await http().get('/items').set(auth).expect(200);
    const res = await http().post('/items').set(auth).expect(403);
    expect(res.body).toMatchObject({
      code: 'SUBSCRIPTION_READ_ONLY',
      details: { subscriptionStatus: 'EXPIRED' },
    });
  });

  it('READ_ONLY: sync/pull 200, sync/push 403, marked export 201', async () => {
    tenantRow.current = row({ subscription_status: 'READ_ONLY' });
    await http().get('/sync/pull').set(auth).expect(200);
    await http().post('/sync/push').set(auth).expect(403);
    await http().post('/items/export').set(auth).expect(201);
  });

  it('SUSPENDED (old JWT): reads and sync refused, logout and platform still reachable', async () => {
    tenantRow.current = row({ subscription_status: 'SUSPENDED' });
    const res = await http().get('/items').set(auth).expect(403);
    expect(res.body.code).toBe('SUBSCRIPTION_SUSPENDED');
    await http().get('/sync/pull').set(auth).expect(403);
    await http().post('/auth/logout').set(auth).expect(201);
    await http().post('/platform/organizations').set(auth).expect(201);
  });

  it('PENDING: no client access', async () => {
    tenantRow.current = row({ subscription_status: 'PENDING', activated_at: null });
    const res = await http().get('/items').set(auth).expect(403);
    expect(res.body.code).toBe('SUBSCRIPTION_PENDING');
  });

  it('public probe needs no token and no subscription', async () => {
    dataSource.query.mockClear();
    await http().get('/health').expect(200);
    expect(dataSource.query).not.toHaveBeenCalled();
  });

  it('no token is still 401 (authentication runs first)', async () => {
    await http().get('/items').expect(401);
  });
});
