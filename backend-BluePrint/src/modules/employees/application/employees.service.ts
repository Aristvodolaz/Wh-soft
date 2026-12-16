import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { JwtPayload } from '../../../shared/decorators/current-user.decorator';
import { Sql } from '../../inventory/application/services/stock-move';
import {
  addEmployeeShift,
  changeEmployeeRole,
  createEmployee,
  deactivateEmployee,
  setEmployeePin,
  updateEmployeeProfile,
} from './employee-admin';

function sqlOf(manager: { query: (text: string, params?: unknown[]) => Promise<unknown> }): Sql {
  return {
    async query(text, params) {
      const result = await manager.query(text, params);
      return Array.isArray(result) ? result : [];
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
      }),
    );
  }

  updateProfile(actor: JwtPayload, userId: string, input: { firstName: string; lastName: string }) {
    return this.dataSource.transaction((manager) =>
      updateEmployeeProfile(sqlOf(manager), {
        ...input,
        tenantId: actor.tenantId,
        actorId: actor.sub,
        userId,
      }),
    );
  }

  changeRole(actor: JwtPayload, userId: string, role: string) {
    return this.dataSource.transaction((manager) =>
      changeEmployeeRole(sqlOf(manager), {
        tenantId: actor.tenantId,
        actorId: actor.sub,
        userId,
        role,
      }),
    );
  }

  deactivate(actor: JwtPayload, userId: string) {
    return this.dataSource.transaction((manager) =>
      deactivateEmployee(sqlOf(manager), { tenantId: actor.tenantId, actorId: actor.sub, userId }),
    );
  }

  setPin(actor: JwtPayload, userId: string, pin: string) {
    return this.dataSource.transaction((manager) =>
      setEmployeePin(sqlOf(manager), { tenantId: actor.tenantId, actorId: actor.sub, userId, pin }),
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
