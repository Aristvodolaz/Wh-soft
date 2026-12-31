import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { JwtPayload } from '../../../shared/decorators/current-user.decorator';
import { Sql } from '../../inventory/application/services/stock-move';
import {
  activateEmployee,
  addEmployeeShift,
  attachEmployee,
  cancelEmployeeShift,
  changeEmployeeRole,
  createEmployee,
  deactivateEmployee,
  detachEmployee,
  setEmployeePin,
  setWarehouseAccess,
  updateEmployeeProfile,
} from './employee-admin';
import { rowsOf } from '../../../shared/database/rows-of';

function sqlOf(manager: { query: (text: string, params?: unknown[]) => Promise<unknown> }): Sql {
  return {
    async query(text, params) {
      return rowsOf(await manager.query(text, params));
    },
  };
}

@Injectable()
export class EmployeesService {
  constructor(private readonly dataSource: DataSource) {}

  create(
    actor: JwtPayload,
    input: {
      email: string;
      password: string;
      pin?: string;
      firstName: string;
      lastName: string;
      role: string;
      warehouseId: string;
    },
  ) {
    return this.dataSource.transaction((manager) =>
      createEmployee(sqlOf(manager), {
        ...input,
        id: randomUUID(),
        tenantId: actor.tenantId,
        actorId: actor.sub,
        allowed: actor.read_warehouses,
      }),
    );
  }

  updateProfile(actor: JwtPayload, userId: string, input: { firstName: string; lastName: string }) {
    return this.dataSource.transaction((manager) =>
      updateEmployeeProfile(sqlOf(manager), {
        ...input,
        tenantId: actor.tenantId,
        actorId: actor.sub,
        allowed: actor.read_warehouses,
        userId,
      }),
    );
  }

  changeRole(actor: JwtPayload, userId: string, role: string) {
    return this.dataSource.transaction((manager) =>
      changeEmployeeRole(sqlOf(manager), {
        tenantId: actor.tenantId,
        actorId: actor.sub,
        allowed: actor.read_warehouses,
        userId,
        role,
      }),
    );
  }

  deactivate(actor: JwtPayload, userId: string) {
    return this.dataSource.transaction((manager) =>
      deactivateEmployee(sqlOf(manager), {
        tenantId: actor.tenantId,
        actorId: actor.sub,
        allowed: actor.read_warehouses,
        userId,
      }),
    );
  }

  activate(actor: JwtPayload, userId: string) {
    return this.dataSource.transaction((manager) =>
      activateEmployee(sqlOf(manager), {
        tenantId: actor.tenantId,
        actorId: actor.sub,
        allowed: actor.read_warehouses,
        userId,
      }),
    );
  }

  setPin(actor: JwtPayload, userId: string, pin: string) {
    return this.dataSource.transaction((manager) =>
      setEmployeePin(sqlOf(manager), {
        tenantId: actor.tenantId,
        actorId: actor.sub,
        allowed: actor.read_warehouses,
        userId,
        pin,
      }),
    );
  }

  setWarehouseAccess(actor: JwtPayload, userId: string, warehouseIds: string[] | null) {
    return this.dataSource.transaction((manager) =>
      setWarehouseAccess(sqlOf(manager), {
        tenantId: actor.tenantId,
        actorId: actor.sub,
        allowed: actor.read_warehouses,
        userId,
        warehouseIds,
      }),
    );
  }

  cancelShift(actor: JwtPayload, userId: string, warehouseId: string, shiftId: string) {
    return this.dataSource.transaction((manager) =>
      cancelEmployeeShift(sqlOf(manager), {
        tenantId: actor.tenantId,
        actorId: actor.sub,
        userId,
        warehouseId,
        shiftId,
      }),
    );
  }

  attach(actor: JwtPayload, userId: string, warehouseId: string) {
    return this.dataSource.transaction((manager) =>
      attachEmployee(sqlOf(manager), {
        tenantId: actor.tenantId,
        actorId: actor.sub,
        userId,
        warehouseId,
      }),
    );
  }

  detach(actor: JwtPayload, userId: string, warehouseId: string) {
    return this.dataSource.transaction((manager) =>
      detachEmployee(sqlOf(manager), {
        tenantId: actor.tenantId,
        actorId: actor.sub,
        userId,
        warehouseId,
      }),
    );
  }

  addShift(
    actor: JwtPayload,
    userId: string,
    input: { warehouseId: string; startsAt: string; endsAt: string },
  ) {
    return this.dataSource.transaction((manager) =>
      addEmployeeShift(sqlOf(manager), {
        ...input,
        id: randomUUID(),
        tenantId: actor.tenantId,
        actorId: actor.sub,
        userId,
      }),
    );
  }
}
