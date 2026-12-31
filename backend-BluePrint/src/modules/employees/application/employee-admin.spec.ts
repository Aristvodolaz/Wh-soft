import { AppException } from '../../../shared/exceptions/app.exception';
import { base, fakeDb, T } from './employee-admin.fake-db';
import {
  activateEmployee,
  addEmployeeShift,
  changeEmployeeRole,
  createEmployee,
  deactivateEmployee,
  setEmployeePin,
  updateEmployeeProfile,
} from './employee-admin';

const newEmployee = (role: string, actorId = 'mgr') => ({
  id: `new-${role}`,
  tenantId: T,
  actorId,
  email: `${role}@example.com`,
  password: 'secret-pass',
  firstName: 'A',
  lastName: 'B',
  role,
  warehouseId: 'wh',
});

async function expectForbidden(p: Promise<unknown>) {
  await expect(p).rejects.toMatchObject({ status: 403 });
}

describe('employee-admin role policy', () => {
  describe('MANAGER is refused', () => {
    it.each(['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'MANAGER', 'ANALYST'])(
      'creating %s',
      async (role) => {
        const db = fakeDb(base());
        await expectForbidden(createEmployee(db.sql, newEmployee(role)));
        expect(db.users.has(`new-${role}`)).toBe(false);
        expect(db.audits).toHaveLength(0);
      },
    );

    it('promoting a worker to MANAGER (no self-assigned peers)', async () => {
      const db = fakeDb(base());
      await expectForbidden(
        changeEmployeeRole(db.sql, {
          tenantId: T,
          actorId: 'mgr',
          userId: 'worker',
          role: 'MANAGER',
        }),
      );
      expect(db.users.get('worker')!.role).toBe('WORKER');
    });

    it.each(['SUPER_ADMIN', 'WAREHOUSE_ADMIN'])('promoting a worker to %s', async (role) => {
      const db = fakeDb(base());
      await expectForbidden(
        changeEmployeeRole(db.sql, { tenantId: T, actorId: 'mgr', userId: 'worker', role }),
      );
    });

    it('changing its own role', async () => {
      const db = fakeDb(base());
      await expectForbidden(
        changeEmployeeRole(db.sql, {
          tenantId: T,
          actorId: 'mgr',
          userId: 'mgr',
          role: 'SUPER_ADMIN',
        }),
      );
      expect(db.users.get('mgr')!.role).toBe('MANAGER');
    });

    it.each(['mgr2', 'wadmin', 'admin1'])('changing the role of %s', async (userId) => {
      const db = fakeDb(base());
      await expectForbidden(
        changeEmployeeRole(db.sql, { tenantId: T, actorId: 'mgr', userId, role: 'WORKER' }),
      );
    });

    it.each(['mgr2', 'wadmin', 'admin1', 'analyst'])('deactivating %s', async (userId) => {
      const db = fakeDb(base());
      await expectForbidden(deactivateEmployee(db.sql, { tenantId: T, actorId: 'mgr', userId }));
      expect(db.users.get(userId)!.isActive).toBe(true);
      expect(db.revoked).toHaveLength(0);
    });

    it.each(['admin1', 'wadmin', 'mgr2'])(
      'resetting the PIN of %s (PIN sign-in takeover)',
      async (userId) => {
        const db = fakeDb(base());
        await expectForbidden(
          setEmployeePin(db.sql, { tenantId: T, actorId: 'mgr', userId, pin: '1234' }),
        );
      },
    );

    it('editing the profile of an administrator', async () => {
      const db = fakeDb(base());
      await expectForbidden(
        updateEmployeeProfile(db.sql, {
          tenantId: T,
          actorId: 'mgr',
          userId: 'admin1',
          firstName: 'x',
          lastName: 'y',
        }),
      );
    });

    it('scheduling an administrator', async () => {
      const db = fakeDb(base());
      await expectForbidden(
        addEmployeeShift(db.sql, {
          id: 's',
          tenantId: T,
          actorId: 'mgr',
          userId: 'wadmin',
          warehouseId: 'wh',
          startsAt: '2026-01-01T08:00:00Z',
          endsAt: '2026-01-01T16:00:00Z',
        }),
      );
    });
  });

  it('MANAGER manages a WORKER', async () => {
    const db = fakeDb(base());
    await createEmployee(db.sql, newEmployee('WORKER'));
    await setEmployeePin(db.sql, { tenantId: T, actorId: 'mgr', userId: 'worker', pin: '1234' });
    expect(db.revoked).toEqual(['worker']);
    await deactivateEmployee(db.sql, { tenantId: T, actorId: 'mgr', userId: 'worker' });
    expect(db.users.get('new-WORKER')!.role).toBe('WORKER');
    expect(db.users.get('worker')!.isActive).toBe(false);
    expect(db.revoked).toEqual(['worker', 'worker']);
  });

  it('whoever may deactivate may activate, nobody else', async () => {
    const rows = base().map((r) =>
      r.tenantId === T && r.id !== 'mgr' ? { ...r, isActive: false } : r,
    );
    const db = fakeDb(rows);
    for (const userId of ['mgr2', 'wadmin', 'admin1', 'analyst', 'mgr']) {
      await expectForbidden(activateEmployee(db.sql, { tenantId: T, actorId: 'mgr', userId }));
    }
    await expect(
      activateEmployee(db.sql, { tenantId: T, actorId: 'mgr', userId: 'foreignWorker' }),
    ).rejects.toMatchObject({ status: 404 });
    expect(db.audits).toHaveLength(0);

    await activateEmployee(db.sql, { tenantId: T, actorId: 'mgr', userId: 'worker' });
    expect(db.users.get('worker')!.isActive).toBe(true);
    expect(db.audits).toMatchObject([{ action: 'ACTIVATE', targetId: 'worker' }]);
  });

  it('the actor role is read from the database, not the token: a demoted manager is refused', async () => {
    const rows = base();
    rows.find((r) => r.id === 'mgr')!.role = 'WORKER';
    const db = fakeDb(rows);
    await expectForbidden(createEmployee(db.sql, newEmployee('WORKER')));
  });

  it('an inactive actor is refused', async () => {
    const rows = base();
    rows.find((r) => r.id === 'admin1')!.isActive = false;
    rows.push({ id: 'admin2', tenantId: T, role: 'SUPER_ADMIN', isActive: true });
    const db = fakeDb(rows);
    await expectForbidden(
      deactivateEmployee(db.sql, { tenantId: T, actorId: 'admin1', userId: 'worker' }),
    );
  });

  it('SUPER_ADMIN cannot reach another tenant', async () => {
    const db = fakeDb(base());
    await expect(
      changeEmployeeRole(db.sql, {
        tenantId: T,
        actorId: 'admin1',
        userId: 'foreignWorker',
        role: 'MANAGER',
      }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      deactivateEmployee(db.sql, { tenantId: T, actorId: 'admin1', userId: 'foreignAdmin' }),
    ).rejects.toBeInstanceOf(AppException);
    expect(db.users.get('foreignWorker')!.role).toBe('WORKER');
    expect(db.users.get('foreignAdmin')!.isActive).toBe(true);
  });

  it('a foreign-tenant SUPER_ADMIN acting with this tenant id is refused', async () => {
    const db = fakeDb(base());
    await expectForbidden(
      deactivateEmployee(db.sql, { tenantId: T, actorId: 'foreignAdmin', userId: 'worker' }),
    );
  });

  it('rejects a platform role string', async () => {
    const db = fakeDb(base());
    await expect(
      changeEmployeeRole(db.sql, {
        tenantId: T,
        actorId: 'admin1',
        userId: 'worker',
        role: 'PLATFORM_ADMIN',
      }),
    ).rejects.toMatchObject({ status: 422 });
  });

  describe('last active administrator', () => {
    it('cannot be demoted', async () => {
      const rows = base();
      rows.push({ id: 'admin2', tenantId: T, role: 'SUPER_ADMIN', isActive: false });
      const db = fakeDb(rows);
      // admin2 is inactive, so admin1 is the last one; nobody may demote it (self-change is refused too).
      await expectForbidden(
        changeEmployeeRole(db.sql, {
          tenantId: T,
          actorId: 'admin1',
          userId: 'admin1',
          role: 'MANAGER',
        }),
      );
      expect(db.users.get('admin1')!.role).toBe('SUPER_ADMIN');
    });

    it('can be demoted by another admin while one more stays active; then the survivor is protected', async () => {
      const rows = base();
      rows.push({ id: 'admin2', tenantId: T, role: 'SUPER_ADMIN', isActive: true });
      const db = fakeDb(rows);
      await changeEmployeeRole(db.sql, {
        tenantId: T,
        actorId: 'admin2',
        userId: 'admin1',
        role: 'MANAGER',
      });
      expect(db.users.get('admin1')!.role).toBe('MANAGER');
      // admin2 is now the only one and cannot demote or deactivate itself.
      await expectForbidden(
        changeEmployeeRole(db.sql, {
          tenantId: T,
          actorId: 'admin2',
          userId: 'admin2',
          role: 'MANAGER',
        }),
      );
      await expectForbidden(
        deactivateEmployee(db.sql, { tenantId: T, actorId: 'admin2', userId: 'admin2' }),
      );
    });

    it('refuses with 409 when the target is the only active SUPER_ADMIN', async () => {
      // Actor is a SUPER_ADMIN who was deactivated concurrently: admins list holds only the target.
      const db = fakeDb([
        { id: 'admin1', tenantId: T, role: 'SUPER_ADMIN', isActive: true },
        { id: 'admin2', tenantId: T, role: 'SUPER_ADMIN', isActive: true },
      ]);
      const realQuery = db.sql.query.bind(db.sql);
      db.sql.query = async (text, params) =>
        text.includes(`role = 'SUPER_ADMIN' AND is_active = true`)
          ? [{ id: 'admin2' }]
          : realQuery(text, params);
      await expect(
        deactivateEmployee(db.sql, { tenantId: T, actorId: 'admin1', userId: 'admin2' }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        changeEmployeeRole(db.sql, {
          tenantId: T,
          actorId: 'admin1',
          userId: 'admin2',
          role: 'WAREHOUSE_ADMIN',
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(db.users.get('admin2')).toMatchObject({ role: 'SUPER_ADMIN', isActive: true });
    });
  });

  it('a role change revokes sessions and audits old and new role in the tenant', async () => {
    const db = fakeDb(base());
    await changeEmployeeRole(db.sql, {
      tenantId: T,
      actorId: 'admin1',
      userId: 'mgr',
      role: 'WORKER',
    });
    expect(db.users.get('mgr')!.role).toBe('WORKER');
    expect(db.revoked).toEqual(['mgr']);
    expect(db.audits).toEqual([
      {
        tenantId: T,
        actorId: 'admin1',
        action: 'ROLE',
        targetId: 'mgr',
        detail: { from: 'MANAGER', to: 'WORKER' },
      },
    ]);
  });
});
