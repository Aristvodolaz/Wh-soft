import { AppException } from '../../../../shared/exceptions/app.exception';

/**
 * A stock row is one balance for a tenant, warehouse, cell, product, lot, serial and expiry.
 * NULL lot, NULL serial and NULL expiry are the untracked balance and may merge.
 * Rows merge only when every part is equal, and NULL matches only NULL.
 * A different lot, or the same lot with a different expiry, stays separate.
 * A serial number is one physical unit: quantity is 0 or 1, it is unique in the tenant,
 * and it never merges with another serial or with untracked stock.
 */
export interface StockIdentity {
  tenantId: string;
  warehouseId: string;
  cellId?: string | null;
  productId: string;
  lotNumber?: string | null;
  serialNumber?: string | null;
  expiryDate?: string | null;
}

const NIL = '';

export function stockKey(row: StockIdentity): string {
  return [
    row.tenantId,
    row.warehouseId,
    row.cellId ?? NIL,
    row.productId,
    row.lotNumber ?? NIL,
    row.serialNumber ?? NIL,
    row.expiryDate ?? NIL,
  ].join('|');
}

export function sameStock(left: StockIdentity, right: StockIdentity): boolean {
  return stockKey(left) === stockKey(right);
}

export function assertSerialQuantity(
  serialNumber: string | null | undefined,
  quantity: number,
): void {
  if (serialNumber && quantity !== 1) {
    throw AppException.unprocessable('A serial item moves one unit at a time');
  }
}

const MOVE_TYPES = new Set(['TRANSFER', 'INBOUND', 'OUTBOUND', 'RETURN', 'DAMAGED']);

export function assertMoveShape(input: {
  type: string;
  quantity: number;
  fromCellId?: string | null;
  toCellId?: string | null;
}): void {
  if (!Number.isInteger(input.quantity) || input.quantity < 1) {
    throw AppException.unprocessable('Quantity must be a positive integer');
  }
  if (input.type === 'ADJUSTMENT') {
    throw AppException.unprocessable('ADJUSTMENT is not a stock move');
  }
  if (!MOVE_TYPES.has(input.type)) {
    throw AppException.unprocessable(`Unsupported movement type ${input.type}`);
  }
  const from = input.fromCellId ?? null;
  const to = input.toCellId ?? null;
  if (input.type === 'TRANSFER') {
    if (!from || !to) {
      throw AppException.unprocessable('TRANSFER requires a source cell and a destination cell');
    }
    if (from === to) {
      throw AppException.unprocessable('TRANSFER into the same cell is not allowed');
    }
  }
  if ((input.type === 'OUTBOUND' || input.type === 'DAMAGED') && to) {
    throw AppException.unprocessable(`${input.type} does not take a destination cell`);
  }
  if ((input.type === 'INBOUND' || input.type === 'RETURN') && !to) {
    throw AppException.unprocessable(`${input.type} requires a destination cell`);
  }
}
