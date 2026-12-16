import { AppException } from '../../../../shared/exceptions/app.exception';

export type ReservePolicy = 'FIFO' | 'FEFO';
export type ShortagePolicy = 'reject' | 'partial';

export interface ReserveLot {
  id: string;
  quantity: number;
  reservedQuantity: number;
  createdAt: string;
  expiryDate: string | null;
}

export interface Allocation {
  inventoryItemId: string;
  quantity: number;
}

/** Free stock is on-hand minus what other orders already hold. */
export function availableQuantity(quantity: number, reserved: number): number {
  return quantity - reserved;
}

export function sortLots(lots: ReserveLot[], policy: ReservePolicy): ReserveLot[] {
  return [...lots].sort((a, b) => {
    if (policy === 'FEFO' && a.expiryDate !== b.expiryDate) {
      if (a.expiryDate === null) return 1;
      if (b.expiryDate === null) return -1;
      return a.expiryDate < b.expiryDate ? -1 : 1;
    }
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
    if (a.id === b.id) return 0;
    return a.id < b.id ? -1 : 1;
  });
}

/** Allocate from free quantity only. reject throws when the line cannot be filled. */
export function planLineReserve(
  lots: ReserveLot[],
  requested: number,
  policy: ReservePolicy,
  shortage: ShortagePolicy,
): { allocations: Allocation[]; reserved: number; short: number } {
  if (!Number.isInteger(requested) || requested < 1) {
    throw AppException.unprocessable('Order line quantity must be a positive integer');
  }
  let left = requested;
  const allocations: Allocation[] = [];
  for (const lot of sortLots(lots, policy)) {
    const free = availableQuantity(lot.quantity, lot.reservedQuantity);
    if (free <= 0) continue;
    const take = Math.min(free, left);
    allocations.push({ inventoryItemId: lot.id, quantity: take });
    left -= take;
    if (left === 0) break;
  }
  if (left > 0 && shortage === 'reject') {
    throw AppException.unprocessable('Insufficient available quantity');
  }
  return { allocations, reserved: requested - left, short: left };
}

/** Confirm needs lines. Outbound and transfer also need a full reserve. */
export function assertConfirmAllowed(input: {
  type: string;
  lines: Array<{ requestedQuantity: number; allocatedQuantity: number }>;
}): void {
  if (input.lines.length === 0) {
    throw AppException.unprocessable('Empty order cannot be confirmed');
  }
  if (
    input.lines.some(
      (line) => !Number.isInteger(line.requestedQuantity) || line.requestedQuantity < 1,
    )
  ) {
    throw AppException.unprocessable('Incomplete order cannot be confirmed');
  }
  if (input.type === 'OUTBOUND' || input.type === 'TRANSFER') {
    if (input.lines.some((line) => line.allocatedQuantity !== line.requestedQuantity)) {
      throw AppException.unprocessable('Incomplete order cannot be confirmed');
    }
  }
}

/** A released reservation contributes nothing the second time. */
export function releaseQuantity(alreadyReleased: boolean, quantity: number): number {
  return alreadyReleased ? 0 : quantity;
}
