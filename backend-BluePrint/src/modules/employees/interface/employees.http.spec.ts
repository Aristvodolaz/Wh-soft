import { CanActivate, ExecutionContext, INestApplication, ValidationPipe } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import * as request from 'supertest';
import { EmployeesService } from '../application/employees.service';
import { fakeDb } from '../application/employee-admin.fake-db';
import { EmployeesController } from './employees.controller';

const T = '00000000-0000-4000-8000-0000000000a1';
const ADMIN = '00000000-0000-4000-8000-0000000000b1';
const MGR = '00000000-0000-4000-8000-0000000000b2';
const WORKER = '00000000-0000-4000-8000-0000000000b3';
const WH = '00000000-0000-4000-8000-0000000000c1';

/** Stands in for the JWT strategy: the caller id comes from a header, the role from the fake users table. */
function jwtFrom(db: ReturnType<typeof fakeDb>): CanActivate {
  return {
    canActivate(ctx: ExecutionContext) {
      const req = ctx.switchToHttp().getRequest();
      const id = req.headers['x-test-user'] as string;
      req.user = { sub: id, tenantId: T, email: 'x@example.com', role: db.users.get(id)?.role };
      return true;
    },
  };
}

describe('HTTP /employees role policy (controller → service → policy)', () => {
  let app: INestApplication;
  let db: ReturnType<typeof fakeDb>;

  beforeEach(async () => {
    db = fakeDb([
      { id: ADMIN, tenantId: T, role: 'SUPER_ADMIN', isActive: true },
      { id: MGR, tenantId: T, role: 'MANAGER', isActive: true },
      { id: WORKER, tenantId: T, role: 'WORKER', isActive: true },
    ]);
    const dataSource = { transaction: (cb: (m: unknown) => unknown) => cb(db.sql) };
    const moduleRef = await Test.createTestingModule({
      controllers: [EmployeesController],
      providers: [EmployeesService, { provide: DataSource, useValue: dataSource }],
    })
      .overrideGuard(AuthGuard('jwt'))
      .useValue(jwtFrom(db))
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
    await app.init();
  });

  afterEach(() => app.close());

  const employee = (role: string) => ({
    email: `${role.toLowerCase()}@example.com`,
    password: 'secret-pass',
    firstName: 'A',
    lastName: 'B',
    role,
    warehouseId: WH,
  });

  it.each(['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'MANAGER'])(
    'MANAGER POST /employees role=%s → 403',
    async (role) => {
      await request(app.getHttpServer())
        .post('/employees')
        .set('x-test-user', MGR)
        .send(employee(role))
        .expect(403);
      expect(db.audits).toHaveLength(0);
    },
  );

  it('MANAGER POST /employees role=WORKER → 201', async () => {
    await request(app.getHttpServer())
      .post('/employees')
      .set('x-test-user', MGR)
      .send(employee('WORKER'))
      .expect(201);
  });

  it('MANAGER PATCH own role to SUPER_ADMIN → 403', async () => {
    await request(app.getHttpServer())
      .patch(`/employees/${MGR}/role`)
      .set('x-test-user', MGR)
      .send({ role: 'SUPER_ADMIN' })
      .expect(403);
    expect(db.users.get(MGR)!.role).toBe('MANAGER');
  });

  it('MANAGER deactivates SUPER_ADMIN → 403; resets admin PIN → 403', async () => {
    await request(app.getHttpServer())
      .post(`/employees/${ADMIN}/deactivate`)
      .set('x-test-user', MGR)
      .expect(403);
    await request(app.getHttpServer())
      .post(`/employees/${ADMIN}/pin`)
      .set('x-test-user', MGR)
      .send({ pin: '1234' })
      .expect(403);
    expect(db.users.get(ADMIN)!.isActive).toBe(true);
  });

  it('PATCH role=PLATFORM_ADMIN is rejected by validation → 400', async () => {
    await request(app.getHttpServer())
      .patch(`/employees/${WORKER}/role`)
      .set('x-test-user', ADMIN)
      .send({ role: 'PLATFORM_ADMIN' })
      .expect(400);
  });

  it('SUPER_ADMIN promotes a worker → 200, sessions revoked, audit has from/to', async () => {
    await request(app.getHttpServer())
      .patch(`/employees/${WORKER}/role`)
      .set('x-test-user', ADMIN)
      .send({ role: 'MANAGER' })
      .expect(200);
    expect(db.revoked).toEqual([WORKER]);
    expect(db.audits[0]).toMatchObject({
      action: 'ROLE',
      actorId: ADMIN,
      detail: { from: 'WORKER', to: 'MANAGER' },
    });
  });
});
