import { HttpStatus } from '@nestjs/common';
import { AppException } from '../exceptions/app.exception';

/** `allowed`: the caller's live warehouse allowlist (null = no restriction). */
export function assertWarehouseAllowed(
  allowed: string[] | null | undefined,
  warehouseId: string,
): void {
  if (!Array.isArray(allowed) || allowed.includes(warehouseId)) return;
  throw new AppException(
    'WAREHOUSE_ACCESS_DENIED',
    'У вас нет прав доступа к складу этой операции.',
    HttpStatus.FORBIDDEN,
  );
}
